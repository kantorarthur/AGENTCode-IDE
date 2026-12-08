#include "order_book.hpp"

#include <algorithm>

void OrderBook::insert(const Order& order)
{
    auto position = std::lower_bound(orders.begin(), orders.end(), order, [](const Order& left, const Order& right) { return left.price < right.price; });
    orders.insert(position, order);
}

size_t OrderBook::depth() const
{
    return orders.size();
}
