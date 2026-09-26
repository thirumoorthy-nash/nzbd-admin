# NZBD Admin

Standalone admin console for NashZero. It lists every user in the `users` collection of the
`NZBD` MongoDB database and lets an admin toggle `is_active` for each user.

It is fully separate from `nzbd-backend` and `nzbd-frontend` and uses the same stacks and
versions:

| Part       | Stack                                                          | Port |
|------------|----------------------------------------------------------------|------|
| `backend`  | FastAPI 0.135.1, Uvicorn 0.41.0, Motor 3.7.1, PyMongo 4.16.0  | 8001 |
| `frontend` | React 18.3, Vite 6, TypeScript 6, MUI 7, axios, React Router 7 | 3001 |

## Access

Admins are stored separately from app users, in the `admin-users` collection of the `NZBD`
database. There is no sign-up; add admin documents manually:

```js
db["admin-users"].insertOne({
  username: "admin",
  email: "admin@nashzero.com",        // lowercase
  hashed_password: "<bcrypt hash>",
  is_active: true                      // false (or delete the document) to revoke access
})
```

Generate the bcrypt hash from the backend folder:

```bash
./venv/bin/python -c "import bcrypt, getpass; print(bcrypt.hashpw(getpass.getpass().encode(), bcrypt.gensalt()).decode())"
```

Admins sign in with either the username or the email. Access is re-checked on every request.

## Run

```bash
# Backend
cd backend
python3.12 -m venv venv && ./venv/bin/pip install -r requirements.txt   # first time only
cp .env.example .env    # first time only: set MONGODB_URI and ADMIN_JWT_SECRET
./start.sh              # http://localhost:8001  (API docs at /docs)

# Frontend
cd frontend
npm install             # first time only
npm run dev             # http://localhost:3001
```

The Vite dev server proxies `/api` to the backend (see `frontend/.env`).

## API

| Method | Path                                   | Description                    |
|--------|----------------------------------------|--------------------------------|
| POST   | `/api/admin/auth/login`                | Form login, returns a JWT      |
| GET    | `/api/admin/auth/me`                   | Current admin                  |
| GET    | `/api/admin/users`                     | All users (no password fields) |
| PATCH  | `/api/admin/users/{user_id}/status`    | Body `{"is_active": bool}`     |

Deactivated users can no longer log in or refresh their token in the main `nzbd-backend`.
