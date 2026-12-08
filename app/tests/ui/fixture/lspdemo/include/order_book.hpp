#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

struct Order
{
    uint64_t id;
    int64_t price;
    uint32_t quantity;
};

class OrderBook
{
public:
    /// Adds an order and keeps the book sorted by price.
    void insert(const Order& order);
    size_t depth() const;

private:
    std::vector<Order> orders;
};
