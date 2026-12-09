// agentcore sidecar: reads JSON requests line by line from stdin and writes
// one JSON response per line to stdout. Requests are served on a thread pool,
// so a slow project scan does not block prompt linting while the user types.

#include "agentcore/project_scan.hpp"
#include "agentcore/protocol.hpp"

#include <algorithm>
#include <condition_variable>
#include <deque>
#include <iostream>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace
{

class RequestQueue
{
public:
    void push(std::string request)
    {
        {
            std::scoped_lock lock(mutex);
            requests.push_back(std::move(request));
        }
        available.notify_one();
    }

    void close()
    {
        {
            std::scoped_lock lock(mutex);
            closed = true;
        }
        available.notify_all();
    }

    std::optional<std::string> pop()
    {
        std::unique_lock lock(mutex);
        available.wait(lock, [this] { return closed || !requests.empty(); });
        if(requests.empty())
            return std::nullopt;

        std::string request = std::move(requests.front());
        requests.pop_front();
        return request;
    }

private:
    std::mutex mutex;
    std::condition_variable available;
    std::deque<std::string> requests;
    bool closed = false;
};

} // namespace

int main()
{
    agentcore::useUtf8Paths();
    std::ios::sync_with_stdio(false);

    agentcore::CoreService service;
    RequestQueue queue;
    std::mutex outputMutex;

    const auto serve = [&]
    {
        while(std::optional<std::string> line = queue.pop())
        {
            const nlohmann::json request = nlohmann::json::parse(*line, nullptr, false);
            nlohmann::json response;
            if(request.is_discarded() || !request.is_object()) [[unlikely]]
                response = {{"id", nullptr}, {"error", {{"message", "Request is not a JSON object"}}}};
            else
                response = service.handle(request);

            const std::string text = response.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
            std::scoped_lock lock(outputMutex);
            std::cout << text << '\n' << std::flush;
        }
    };

    const size_t workerCount = std::clamp<size_t>(std::thread::hardware_concurrency(), 2, 8);
    {
        std::vector<std::jthread> workers;
        workers.reserve(workerCount);
        for(size_t index = 0; index < workerCount; ++index)
            workers.emplace_back(serve);

        std::string line;
        while(std::getline(std::cin, line))
        {
            if(!line.empty() && line.back() == '\r')
                line.pop_back();
            if(line.empty())
                continue;
            queue.push(std::move(line));
        }
        queue.close();
    }
    return 0;
}
