#include "agentcore/project_scan.hpp"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <clocale>
#include <fstream>
#include <system_error>
#include <thread>

namespace agentcore
{

void useUtf8Paths()
{
#ifdef _WIN32
    // Only the characters: numbers keep their decimal point.
    std::setlocale(LC_CTYPE, ".UTF8");
#endif
}

namespace
{

namespace fs = std::filesystem;

struct PendingFile
{
    fs::path absolutePath;
    std::string relativePath;
    uint64_t bytes = 0;
    bool counted = false;
};

bool readWholeFile(const fs::path& path, uint64_t expectedBytes, std::string& buffer)
{
    std::ifstream stream(path, std::ios::binary);
    if(!stream)
        return false;
    buffer.resize(static_cast<size_t>(expectedBytes));
    stream.read(buffer.data(), static_cast<std::streamsize>(expectedBytes));
    buffer.resize(static_cast<size_t>(stream.gcount()));
    return true;
}

bool belongsToProject(std::string_view fileName, const ScanOptions& options)
{
    if(options.extensions.empty())
        return hasSourceExtension(fileName);

    const auto endsWith = [fileName](const std::string& extension) { return fileName.ends_with(extension); };
    return std::ranges::any_of(options.extensions, endsWith)
        || std::ranges::find(options.fileNames, fileName) != options.fileNames.end()
        || std::ranges::any_of(commonExtensions, [fileName](std::string_view extension) { return fileName.ends_with(extension); });
}

std::vector<PendingFile> collectFiles(const fs::path& root, const ScanOptions& options, uint32_t& skippedFiles)
{
    std::vector<PendingFile> pending;
    std::error_code error;
    fs::recursive_directory_iterator iterator(root, fs::directory_options::skip_permission_denied, error);
    const fs::recursive_directory_iterator end;

    for(; !error && iterator != end; iterator.increment(error))
    {
        const fs::directory_entry& entry = *iterator;
        const std::string fileName = entry.path().filename().string();

        if(entry.is_directory(error))
        {
            const bool ignoredByProfile = std::ranges::find(options.ignoreDirs, fileName) != options.ignoreDirs.end();
            if(isIgnoredDirectory(fileName) || ignoredByProfile)
                iterator.disable_recursion_pending();
            continue;
        }
        if(!entry.is_regular_file(error))
        {
            error.clear();
            continue;
        }
        if(pending.size() >= options.maxListedFiles)
        {
            ++skippedFiles;
            continue;
        }

        uint64_t bytes = entry.file_size(error);
        if(error)
        {
            bytes = 0;
            error.clear();
        }
        bool counted = belongsToProject(fileName, options);
        if(counted && bytes > options.maxFileBytes)
        {
            ++skippedFiles;
            counted = false;
        }
        pending.push_back({entry.path(), entry.path().lexically_relative(root).generic_string(), bytes, counted});
    }

    // Stable order makes results reproducible regardless of directory iteration order.
    std::ranges::sort(pending, {}, &PendingFile::relativePath);
    return pending;
}

std::string toLower(std::string_view text)
{
    std::string lowered(text);
    for(char& character : lowered)
        character = static_cast<char>(std::tolower(static_cast<unsigned char>(character)));
    return lowered;
}

std::string readDigitsAfter(std::string_view text, size_t position)
{
    while(position < text.size() && (text[position] == ' ' || text[position] == '\t'))
        ++position;

    std::string digits;
    while(position < text.size() && std::isdigit(static_cast<unsigned char>(text[position])) != 0)
        digits.push_back(text[position++]);
    return digits;
}

bool hasCompileCommands(const fs::path& root)
{
    std::error_code error;
    if(fs::exists(root / "compile_commands.json", error))
        return true;

    for(const fs::directory_entry& entry : fs::directory_iterator(root, error))
    {
        const std::string name = entry.path().filename().string();
        const bool looksLikeBuildDirectory = name.starts_with("build") || name.starts_with("cmake-build") || name == "out";
        if(looksLikeBuildDirectory && entry.is_directory(error) && fs::exists(entry.path() / "compile_commands.json", error))
            return true;
    }
    return false;
}

} // namespace

ToolchainInfo parseCmakeLists(std::string_view cmakeText)
{
    ToolchainInfo info;
    info.usesCmake = true;

    // CMake commands are case-insensitive, so search a lowered copy with the same offsets.
    const std::string lowered = toLower(cmakeText);

    if(const size_t projectPosition = lowered.find("project("); projectPosition != std::string::npos)
    {
        size_t position = projectPosition + std::string_view("project(").size();
        while(position < cmakeText.size() && std::isspace(static_cast<unsigned char>(cmakeText[position])) != 0)
            ++position;

        const size_t nameEnd = cmakeText.find_first_of(" \t\r\n)", position);
        if(nameEnd != std::string_view::npos)
            info.projectName = std::string(cmakeText.substr(position, nameEnd - position));
    }

    constexpr std::string_view standardVariable = "cmake_cxx_standard";
    for(size_t position = lowered.find(standardVariable); position != std::string::npos; position = lowered.find(standardVariable, position + 1))
    {
        // Skip CMAKE_CXX_STANDARD_REQUIRED and similar variables.
        const size_t after = position + standardVariable.size();
        if(after < lowered.size() && lowered[after] == '_')
            continue;

        info.cxxStandard = readDigitsAfter(cmakeText, after);
        if(!info.cxxStandard.empty())
            return info;
    }

    if(const size_t featurePosition = lowered.find("cxx_std_"); featurePosition != std::string::npos)
        info.cxxStandard = readDigitsAfter(cmakeText, featurePosition + std::string_view("cxx_std_").size());
    return info;
}

ProjectScan scanProject(const std::filesystem::path& root, const ScanOptions& options)
{
    ProjectScan scan;
    std::vector<PendingFile> pending = collectFiles(root, options, scan.skippedFiles);
    scan.files.resize(pending.size());

    std::vector<TextStats> statsPerFile(pending.size());
    std::atomic<size_t> nextIndex = 0;
    std::atomic<uint32_t> unreadableFiles = 0;

    // Work stealing through one atomic counter: fast threads take more files,
    // so one large file does not leave the other threads idle.
    const auto worker = [&]
    {
        std::string buffer;
        for(size_t index = nextIndex.fetch_add(1, std::memory_order_relaxed); index < pending.size(); index = nextIndex.fetch_add(1, std::memory_order_relaxed))
        {
            const PendingFile& file = pending[index];
            if(!file.counted)
            {
                scan.files[index] = {file.relativePath, file.bytes, 0, false};
                continue;
            }
            if(!readWholeFile(file.absolutePath, file.bytes, buffer)) [[unlikely]]
            {
                unreadableFiles.fetch_add(1, std::memory_order_relaxed);
                scan.files[index] = {file.relativePath, file.bytes, 0, false};
                continue;
            }

            const TextStats stats = scanText(buffer);
            statsPerFile[index] = stats;
            scan.files[index] = {file.relativePath, stats.bytes, estimateTokens(stats), true};
        }
    };

    constexpr size_t filesPerThread = 16;
    size_t threadCount = options.threadCount != 0 ? options.threadCount : std::max<size_t>(1, std::thread::hardware_concurrency());
    threadCount = std::min(threadCount, std::max<size_t>(1, pending.size() / filesPerThread));

    if(threadCount == 1)
        worker();
    else
    {
        std::vector<std::jthread> workers;
        workers.reserve(threadCount - 1);
        for(size_t index = 1; index < threadCount; ++index)
            workers.emplace_back(worker);
        worker();
    }

    for(const TextStats& stats : statsPerFile)
        scan.total += stats;
    scan.estimatedTokens = estimateTokens(scan.total);
    scan.skippedFiles += unreadableFiles.load();

    std::erase_if(scan.files, [](const ProjectFile& file) { return file.relativePath.empty(); });

    std::error_code error;
    const fs::path cmakeListsPath = root / "CMakeLists.txt";
    if(fs::exists(cmakeListsPath, error))
    {
        std::string cmakeText;
        if(readWholeFile(cmakeListsPath, fs::file_size(cmakeListsPath, error), cmakeText))
            scan.toolchain = parseCmakeLists(cmakeText);
    }
    scan.toolchain.hasCompileCommands = hasCompileCommands(root);
    scan.toolchain.hasClangFormat = fs::exists(root / ".clang-format", error);
    scan.toolchain.hasClaudeMd = fs::exists(root / "CLAUDE.md", error);
    return scan;
}

} // namespace agentcore
