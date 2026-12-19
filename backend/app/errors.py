from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from regisse_kit.observability import security_event


class DomainError(Exception):
    status_code = 400

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class Unauthorized(DomainError):
    status_code = 401


class Forbidden(DomainError):
    status_code = 403


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(DomainError)
    async def _domain(_: Request, exc: DomainError) -> JSONResponse:
        if exc.status_code in (401, 403):
            security_event("dani", f"{exc.status_code}_{exc.code}")  # `code` is one of our own constants
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.code})
