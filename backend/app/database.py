from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorCollection, AsyncIOMotorDatabase

from app.config import settings

_client: AsyncIOMotorClient | None = None


def connect() -> None:
    global _client
    _client = AsyncIOMotorClient(settings.MONGODB_URI, serverSelectionTimeoutMS=5000)


def close() -> None:
    if _client is not None:
        _client.close()


def main_database() -> AsyncIOMotorDatabase:
    if _client is None:
        raise RuntimeError("MongoDB client is not initialised")
    return _client[settings.MONGODB_DB]


def users_collection() -> AsyncIOMotorCollection:
    if _client is None:
        raise RuntimeError("MongoDB client is not initialised")
    return _client[settings.MONGODB_DB]["users"]


def admin_users_collection() -> AsyncIOMotorCollection:
    if _client is None:
        raise RuntimeError("MongoDB client is not initialised")
    return _client[settings.MONGODB_DB]["admin-users"]


def user_sessions_collection() -> AsyncIOMotorCollection:
    if _client is None:
        raise RuntimeError("MongoDB client is not initialised")
    return _client[settings.MONGODB_DB]["user_sessions"]
