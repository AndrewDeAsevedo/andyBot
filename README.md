# Andybot

A Discord bot that:

- replies conversationally when mentioned, and
- checks Andrew's calendar availability when a date/time range is detected.
- Note: it's effectiveness fully depends on which AI you use.

## Requirements

- Node.js 18+ (Node 20 recommended)
- npm
- A Discord bot token
- Ollama running locally at `http://localhost:11434`
- An installed Ollama model matching `llama3.2:3b`

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create environment file:

   ```bash
   cp .env.example .env
   ```

3. Set your Discord token in `.env`:

   ```env
   DISCORD_TOKEN=your_real_token
   ```

## Run

```bash
npm start
```
