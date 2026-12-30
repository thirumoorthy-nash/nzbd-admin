"""Local Linux measurements. Only the elected sampler calls these reads."""

from dataclasses import dataclass
from heapq import nlargest
from pathlib import Path
import os
import re
import time
from collections.abc import Iterator

import psutil

from app.server_monitor.models import CoreUsage, DiskUsage, ProcessUsage, RunOwner, ServiceStatus, Snapshot

PM2_PID_FILE = re.compile(r"([A-Za-z0-9][A-Za-z0-9_.-]{0,62})-\d+\.pid\Z")
CLOCK_TICKS = os.sysconf("SC_CLK_TCK")
PAGE_BYTES = os.sysconf("SC_PAGE_SIZE")
MAIN_SERVICES = (
    "nzbd-backend", "nzbd-simulation-worker", "nzbd-ai-worker", "nzbd-job-worker",
    "nzbd-frontend", "nzbd-reports-api", "nzbd-report-worker",
)
TOP_PROCESSES = 15
THREAD_CANDIDATES = 24
THREAD_READ_BUDGET = 2048  # per sample, busiest processes first
MIN_MULTI_THREAD_CPU_PERCENT = 1


@dataclass(frozen=True, slots=True)
class ProcStat:
    pid: int
    name: str
    parent_pid: int
    cpu_ticks: int
    started_ticks: int
    rss_pages: int
    threads: int
    core: int
    child_ticks: int = 0  # CPU time of finished children, added when the process collects them
    state: str = "R"


def uptime() -> float:
    """Seconds since boot, the clock process start times are measured on."""
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def read_stat(pid: int, directory: str) -> ProcStat | None:
    # comm can contain spaces and closing parentheses. Fields after the last ')' are fixed.
    try:
        with open(f"{directory}/stat", "rb", buffering=0) as stat:
            name_part, _, fields = stat.read(4096).rpartition(b")")
        name = name_part.split(b"(", 1)[1].decode(errors="replace")
        values = fields.split()
        # A zombie stays readable: its CPU time is not in its parent's total until it is collected.
        if values[0] == b"X":
            return None
        return ProcStat(
            pid, name, int(values[1]), int(values[11]) + int(values[12]),
            int(values[19]), max(0, int(values[21])), int(values[17]), int(values[36]),
            state=values[0].decode(), child_ticks=int(values[13]) + int(values[14]),
        )
    except PermissionError:
        raise
    except (OSError, IndexError, ValueError):
        return None


def ancestry(process: ProcStat, processes: dict[int, ProcStat]) -> Iterator[ProcStat]:
    visited = set()
    while process.pid not in visited:
        visited.add(process.pid)
        yield process
        parent = processes.get(process.parent_pid)
        if parent is None or parent.started_ticks > process.started_ticks:
            break
        process = parent


def identify_owner(
    process: ProcStat, processes: dict[int, ProcStat], owners: dict[tuple[int, int], RunOwner],
) -> RunOwner | None:
    for ancestor in ancestry(process, processes):
        owner = owners.get((ancestor.pid, ancestor.started_ticks))
        if owner is not None:
            return owner
    return None


def _pm2_process(
    path: Path, processes: dict[int, ProcStat], boot_seconds: float,
) -> tuple[str, ProcStat | None]:
    try:
        if path.is_symlink():
            return "unknown", None
        with path.open() as pid_file:
            pid = int(pid_file.read(24).strip())
        if pid <= 0:
            return "unknown", None
        process = processes.get(pid)
        if process is None:
            return ("unknown" if psutil.pid_exists(pid) else "stopped"), None
        if process.state in {"Z", "X"} or path.stat().st_mtime < boot_seconds + process.started_ticks / CLOCK_TICKS:
            return "stopped", None
        return "running", process
    except (OSError, ValueError):
        return "unknown", None


def pm2_inventory(
    pids_dir: Path, processes: dict[int, ProcStat], boot_seconds: float, wall: float,
) -> tuple[dict[int, str], list[ServiceStatus]]:
    names: dict[int, str] = {}
    by_name: dict[str, list[tuple[str, ProcStat | None]]] = {}
    daemon, daemon_process = _pm2_process(pids_dir.parent / "pm2.pid", processes, boot_seconds)
    readable = daemon == "running" and daemon_process is not None and daemon_process.name.startswith("PM2")
    try:
        paths = list(pids_dir.iterdir())
    except OSError:
        paths, readable = [], False
    for path in paths:
        match = PM2_PID_FILE.fullmatch(path.name)
        if match is None:
            continue
        name = match[1]
        status, process = _pm2_process(path, processes, boot_seconds)
        by_name.setdefault(name, []).append((status, process))
        if process:
            names[process.pid] = name

    statuses = []
    for name in MAIN_SERVICES:
        instances = by_name.get(name, [])
        running = [process for _, process in instances if process is not None]
        if running:
            # For multiple instances, report how long at least one has been serving.
            start = min(process.started_ticks for process in running)
            seconds = max(0, int(wall - boot_seconds - start / CLOCK_TICKS))
            statuses.append(ServiceStatus(name=name, status="running", uptime_seconds=seconds))
        else:
            unknown = not readable or any(status == "unknown" for status, _ in instances)
            statuses.append(ServiceStatus(name=name, status="unknown" if unknown else "stopped"))
    return names, statuses


def pm2_names(pids_dir: Path, processes: dict[int, ProcStat], boot_seconds: float) -> dict[int, str]:
    names, _ = pm2_inventory(pids_dir, processes, boot_seconds, time.time())
    return names


def process_name(process: ProcStat, processes: dict[int, ProcStat], pm2: dict[int, str]) -> str:
    for ancestor in ancestry(process, processes):
        if ancestor.pid in pm2:
            return pm2[ancestor.pid]
    # comm is the plain process name. Never include args, or a path if a process set one as its name.
    name = re.sub(r"[^a-zA-Z0-9_.+ :@-]", "", process.name.rsplit("/", 1)[-1])
    return name[:64].strip() or "Process"


def _cpu_counters(proc: Path) -> dict[int, tuple[int, int]]:
    cores = {}
    with (proc / "stat").open() as stats:
        for line in stats:
            label, *raw = line.split()
            if label == "cpu":
                continue
            if not label.startswith("cpu") or not label[3:].isdigit():
                break
            fields = list(map(int, raw[:8]))  # guest time is already included in user/nice
            cores[int(label[3:])] = (sum(fields), fields[3] + fields[4])
    return cores


class HostSampler:
    def __init__(self, pids_dir: Path, proc: Path = Path("/proc")):
        self.pids_dir = pids_dir
        self.proc = proc
        self._proc_path = str(proc)
        self._boot_time = psutil.boot_time()
        self._cpu: dict[int, tuple[int, int]] = {}
        self._processes: dict[int, ProcStat] = {}
        self._threads: dict[tuple[int, int, int, int], int] = {}
        self._previous_time: float | None = None
        self._window_start: int | None = None

    def sample(self, users: int | None, owners: dict[tuple[int, int], RunOwner] | None) -> Snapshot:
        now = uptime()
        previous_time, self._previous_time = self._previous_time, now
        elapsed = now - previous_time if previous_time is not None else 0
        # A process or thread started after this did all of its work since the last sample.
        self._window_start = int(previous_time * CLOCK_TICKS) if previous_time is not None else None
        unavailable = []
        if users is None:
            unavailable.append("users_online")
        if owners is None:
            unavailable.append("run_owners")
        cores, total_cpu = self._core_load()
        if total_cpu is None:
            unavailable.append("cpu")
        try:
            memory = psutil.virtual_memory()
            used, total_ram = memory.total - memory.available, memory.total
        except OSError:
            used = total_ram = None
            unavailable.append("ram")
        try:
            load = psutil.getloadavg()
        except OSError:
            load = None
            unavailable.append("load")

        try:
            disk_usage = psutil.disk_usage("/")
            disk = DiskUsage(used_bytes=disk_usage.used, total_bytes=disk_usage.total, percent=disk_usage.percent)
        except OSError:
            disk = None
            unavailable.append("disk")

        processes = {}
        process_reads_denied = False
        try:
            pids = psutil.pids()
        except OSError:
            pids = []
        for pid in pids:
            try:
                stat = read_stat(pid, f"{self._proc_path}/{pid}")
            except PermissionError:
                process_reads_denied = True
                continue
            if stat is not None:
                processes[pid] = stat
        if not processes or process_reads_denied:
            unavailable.append("processes")
        own_cpu = {pid: self._process_cpu(process, elapsed) for pid, process in processes.items()}
        children = self._finished_children(processes) if elapsed else {}
        scores = {
            pid: cpu if cpu is None or pid not in children
            else round(cpu + children[pid] / CLOCK_TICKS / elapsed * 100, 1)
            for pid, cpu in own_cpu.items()
        }
        busiest = nlargest(THREAD_CANDIDATES, processes.values(), key=lambda p: (
            scores[p.pid] is not None, scores[p.pid] or 0, p.rss_pages, -p.pid,
        ))
        thread_cores, incomplete = self._thread_load(busiest, own_cpu, elapsed)
        if incomplete or not elapsed or not processes or process_reads_denied:
            unavailable.append("core_attribution")
        self._processes = processes
        wall = time.time()
        names, services = pm2_inventory(self.pids_dir, processes, self._boot_time, wall)
        if any(service.status == "unknown" for service in services):
            unavailable.append("services")

        winners: dict[int, tuple[float, ProcStat]] = {}
        for process in busiest:
            for core, ticks in thread_cores.get(process.pid, {}).items():
                if core not in winners or ticks > winners[core][0]:
                    winners[core] = (ticks, process)
        for core_usage in cores:
            if winner := winners.get(core_usage.core):
                process = winner[1]
                core_usage.process_name = process_name(process, processes, names)
                core_usage.pid = process.pid

        return Snapshot(
            sampled_at=int(wall * 1000), cpu_percent=total_cpu, ram_used_bytes=used,
            ram_total_bytes=total_ram, users_online=users, load_average=load, cores=cores,
            processes=[
                ProcessUsage(
                    pid=p.pid, name=process_name(p, processes, names), cpu_percent=scores[p.pid],
                    rss_bytes=p.rss_pages * PAGE_BYTES,
                    main_core=max(thread_cores[p.pid], key=thread_cores[p.pid].__getitem__) if thread_cores.get(p.pid) else None,
                    runtime_seconds=max(0, int(wall - self._boot_time - p.started_ticks / CLOCK_TICKS)),
                    owner=identify_owner(p, processes, owners) if owners else None,
                ) for p in busiest[:TOP_PROCESSES]
            ],
            disk=disk, services=services, unavailable=unavailable,
        )

    def _core_load(self) -> tuple[list[CoreUsage], float | None]:
        try:
            current = _cpu_counters(self.proc)
        except (OSError, ValueError, IndexError):
            self._cpu = {}
            return [], None
        cores = []
        total_delta = busy_delta = 0
        for core, (total, idle) in current.items():
            value = None
            if core in self._cpu:
                old_total, old_idle = self._cpu[core]
                delta = total - old_total
                if delta > 0:
                    busy = max(0, min(delta, delta - (idle - old_idle)))
                    value = round(100 * busy / delta, 1)
                    total_delta += delta
                    busy_delta += busy
            cores.append(CoreUsage(core=core, cpu_percent=value))
        self._cpu = current
        overall = round(100 * busy_delta / total_delta, 1) if total_delta else None
        return cores, overall

    def _process_cpu(self, process: ProcStat, elapsed: float) -> float | None:
        previous = self._previous(process)
        if not elapsed or (previous is None and not self._is_new(process)):
            return None
        used = process.cpu_ticks - (previous.cpu_ticks if previous else 0)
        return round(max(0, used) / CLOCK_TICKS / elapsed * 100, 1)

    def _is_new(self, process: ProcStat) -> bool:
        return self._window_start is not None and process.started_ticks >= self._window_start

    def _previous(self, process: ProcStat) -> ProcStat | None:
        previous = self._processes.get(process.pid)
        return previous if previous and previous.started_ticks == process.started_ticks else None

    def _finished_children(self, processes: dict[int, ProcStat]) -> dict[int, int]:
        """CPU ticks since the last sample of children that finished, by the parent that collected them."""
        def alive(process: ProcStat) -> bool:
            now = processes.get(process.pid)
            return now is not None and now.started_ticks == process.started_ticks

        # A parent receives a child's lifetime total; earlier samples already showed part of it.
        already_shown: dict[int, int] = {}
        for gone in self._processes.values():
            if alive(gone):
                continue
            heir = next((p for p in ancestry(gone, self._processes) if alive(p)), None)
            if heir is not None:
                already_shown[heir.pid] = already_shown.get(heir.pid, 0) + gone.cpu_ticks + gone.child_ticks
        result = {}
        for pid, process in processes.items():
            previous = self._previous(process)
            if pid == 1 or (previous is None and not self._is_new(process)):
                continue  # init collects orphans, whose work was not its own
            received = process.child_ticks - (previous.child_ticks if previous else 0)
            if (ticks := received - already_shown.get(pid, 0)) > 0:
                result[pid] = ticks
        return result

    def _thread_load(
        self, busiest: list[ProcStat], scores: dict[int, float | None], elapsed: float,
    ) -> tuple[dict[int, dict[int, float]], bool]:
        current = {}
        contributions: dict[int, dict[int, float]] = {}
        remaining = THREAD_READ_BUDGET
        incomplete = False
        for process in busiest:
            pid = process.pid
            score = scores[pid]
            if process.threads == 1:
                if elapsed and score is not None and score > 0 and process.core >= 0:
                    contributions[pid] = {process.core: score * elapsed * CLOCK_TICKS / 100}
                continue
            if score is not None and score < MIN_MULTI_THREAD_CPU_PERCENT:
                continue  # spare the thread reads for processes doing measurable work
            if remaining < process.threads:
                incomplete = True
            if remaining == 0:
                break
            by_core: dict[int, float] = {}
            count = 0
            try:
                with os.scandir(f"{self._proc_path}/{pid}/task") as threads:
                    for entry in threads:
                        if count >= remaining:
                            break
                        if not entry.name.isdecimal():
                            continue
                        count += 1
                        tid = int(entry.name)
                        thread = read_stat(tid, entry.path)
                        if thread is None:
                            continue
                        key = (pid, process.started_ticks, tid, thread.started_ticks)
                        current[key] = thread.cpu_ticks
                        delta = thread.cpu_ticks - self._threads.get(key, 0 if self._is_new(thread) else thread.cpu_ticks)
                        if delta > 0 and thread.core >= 0:
                            by_core[thread.core] = by_core.get(thread.core, 0) + delta
            except OSError:
                incomplete = True
            remaining -= count
            if by_core:
                contributions[pid] = by_core
            elif score:
                incomplete = True
        self._threads = current
        return contributions, incomplete
