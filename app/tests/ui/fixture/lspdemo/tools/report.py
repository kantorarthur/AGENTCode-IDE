import math


def spread(bid: float, ask: float) -> float:
    return ask - bid


def mid(bid: float, ask: float) -> float:
    return (bid + ask) / 2


levels: int = "ten"
print(spread(1.0, 2.0), math.sqrt(mid(1.0, 3.0)))
