"""KPI kartlarındaki 14 günlük trend çizgileri için ortak yardımcı (v3.9.58).

Geçmiş anlık görüntü tablosu yoktur: seriler bugünkü kayıtlardan geriye doğru hesaplanır
(o gün var olan kayıt = created_at ≤ gün; süresi dolmuş = bitiş < gün …). Silinmiş kayıtlar ve
sonradan değişen alanlar (ör. canlı doğrulama sonucu) geçmişe yansımaz; son eleman daima bugündür
ve kartın kendi sayısıyla aynı kuralla hesaplanır.
"""

from collections.abc import Callable, Iterable
from datetime import datetime, timedelta
from typing import TypeVar

TREND_DAYS = 14
T = TypeVar("T")


def trend_days(now: datetime, n: int = TREND_DAYS) -> list[datetime]:
    """Eskiden yeniye n gün sonu; son eleman = şimdi."""
    end_of = now.replace(hour=23, minute=59, second=59, microsecond=0)
    days = [end_of - timedelta(days=n - 1 - i) for i in range(n)]
    days[-1] = now
    return days


def existed(created: datetime | None, day: datetime) -> bool:
    """Oluşturma zamanı bilinmeyen (eski/taşınmış) kayıt baştan beri var sayılır."""
    return created is None or created <= day


def series(days: list[datetime], items: Iterable[T], pred: Callable[[T, datetime], bool]) -> list[int]:
    rows = list(items)
    return [sum(1 for x in rows if pred(x, d)) for d in days]
