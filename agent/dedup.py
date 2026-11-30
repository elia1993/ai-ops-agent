"""Drop repeats of the same incident within a time window.

Alerting systems re-fire; without this the agent would open one ticket per
notification. In-memory is enough for a single Cloud Run instance
(max-instances=1); a shared store (Firestore/Redis) would be the next step.
"""

import time


class Deduper:
    def __init__(self, minutes: int):
        self.ttl = minutes * 60
        self.seen: dict[str, float] = {}

    def is_duplicate(self, key: str, now: float | None = None) -> bool:
        now = now or time.time()
        self.seen = {k: t for k, t in self.seen.items() if now - t < self.ttl}
        if key in self.seen:
            return True
        self.seen[key] = now
        return False
