.PHONY: setup seed demo demo-reset dev test docker-up docker-down

setup:
	pnpm install
	node scripts/setup.mjs

seed:
	node scripts/seed.mjs

demo:
	node scripts/demo.mjs

demo-reset:
	node scripts/demo-reset.mjs

dev:
	pnpm dev

test:
	pnpm test

docker-up:
	docker compose up --build -d

docker-down:
	docker compose down
