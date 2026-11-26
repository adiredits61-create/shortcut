#!/usr/bin/env bash
# ShortCut: one command to set up and start everything.
set -e
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed. Get Docker Desktop: https://www.docker.com/products/docker-desktop/"
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo
  echo "Paste your Google Gemini API key (free: https://aistudio.google.com/app/apikey)"
  echo "or press Enter to skip and add it later in the UI settings:"
  read -r KEY
  if [ -n "$KEY" ]; then
    sed -i.bak "s|^GEMINI_API_KEY=.*|GEMINI_API_KEY=$KEY|" .env && rm -f .env.bak
  fi
fi

PORT=$(grep -E '^SHORTCUT_PORT=' .env | cut -d= -f2); PORT=${PORT:-8080}
echo "Building and starting (the first time takes 10-20 minutes)..."
docker compose up -d --build
echo
echo "Ready: http://localhost:$PORT"
( command -v xdg-open >/dev/null && xdg-open "http://localhost:$PORT" ) || ( command -v open >/dev/null && open "http://localhost:$PORT" ) || true
