#include <iostream>

#include "order_book.hpp"

int main()
{
    OrderBook book;
    book.insert({1, 10050, 200});
    std::cout << book.depth() << '\n';
    return missingValue;
}
