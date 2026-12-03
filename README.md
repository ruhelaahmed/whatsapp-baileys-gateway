# WhatsApp Baileys Gateway

Node.js WhatsApp messaging gateway built with Baileys for session management and outbound messaging APIs.

## Features
- Clean, modular project structure ready for local development
- Environment-based configuration (secrets kept out of source control)
- Practical reference implementation you can extend for production use

## Tech Stack
Node.js, Baileys, Express

## Getting Started
### Node.js
```bash
npm install
npm run dev
```

## Configuration
Create a local `.env` for API keys and connection strings as required by the application. Do not commit secrets.

## Repository Hygiene
- No CI/CD pipelines are included in this repository
- Runtime artifacts (`node_modules`, `venv`, caches, sessions) are gitignored
- Replace placeholder credentials before running integrations

## License
This project is provided as source code for portfolio and development use. Add an explicit license file if you plan to redistribute.
