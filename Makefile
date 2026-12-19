.PHONY: up down logs test parity
COMPOSE = docker compose -f compose.platform.yaml
up:        ## build and start behind the shared Caddy (needs infra_net and .env.platform)
	$(COMPOSE) up -d --build --wait
down:
	$(COMPOSE) down
logs:
	$(COMPOSE) logs -f --tail=100 web
test:      ## backend tests and migration, in throwaway containers
	tests/run.sh

parity:    ## browser engine and server engine give the same results (python3 + node)
	python3 tests/parity.py
