"""Shared API error type."""

from __future__ import annotations

from app.schemas import ErrorCode, ErrorDetail, ErrorEnvelope


class ApiError(Exception):
    """An error that maps onto the shared REST error envelope."""

    def __init__(self, status_code: int, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message

    def envelope(self) -> dict[str, object]:
        return ErrorEnvelope(error=ErrorDetail(code=self.code, message=self.message)).model_dump(
            mode="json"
        )
