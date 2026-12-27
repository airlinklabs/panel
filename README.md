# Airlink Panel

Open-source game server management panel. Deploy, monitor, and manage game servers from your browser.

## Install in one command

**Linux / macOS:**
```bash
curl -fsSL https://raw.githubusercontent.com/airlinklabs/panel/main/scripts/install-panel.sh | bash
```

**Windows (PowerShell):**
```powershell
iwr -useb https://raw.githubusercontent.com/airlinklabs/panel/main/scripts/install-panel.ps1 | iex
```

The installer sets up Bun, clones the repo, installs dependencies, creates the database, and starts the panel. After it finishes, open `http://localhost:3000` and create your admin account.

## Manual install

```bash
git clone https://github.com/airlinklabs/panel.git
cd panel
bash scripts/install-panel.sh --no-start   # Linux
# or
powershell -ExecutionPolicy Bypass -File scripts/install-panel.ps1 -NoStart  # Windows
```

## Requirements

- [Bun](https://bun.sh) (installed automatically by the installer)
- Git (for cloning)
- Node.js is not required

## Configuration

Copy `api/.env.example` to `api/.env` and adjust settings. Key options:

| Variable | Default | Description |
|----------|---------|-------------|
| `DEV_MODE` | `true` | Use SQLite for dev, Postgres/MariaDB for production |
| `PORT` | `3001` | API port |
| `SESSION_SECRET` | `change_me` | Must be changed in production |

## Features

- Full web UI for admins and users
- Container-based server isolation (Docker)
- Real-time CPU, RAM, disk, and player monitoring
- Multi-user with role-based access control
- Node system for distributing servers across machines
- File manager with upload, edit, and delete
- Backups and restore
- Auto-updates with database migrations

## Documentation

- [Architecture](docs/architecture.md)
- [Route parity](docs/route-parity.md)
- [Theming](docs/theming.md)
- [Migration log](MIGRATION.md)

## License

MIT
