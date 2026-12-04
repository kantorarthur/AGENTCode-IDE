#include "agentcore/prompt_lint.hpp"

#include "agentcore/project_scan.hpp"

#include <cctype>

namespace agentcore
{

namespace
{

constexpr std::array<std::string_view, 8> optimizeWords{"faster", "optimiz", "optimis", "performance", "speed up", "latency", "throughput", "slow"};
constexpr std::array<std::string_view, 8> bugFixWords{"fix", "bug", "crash", "segfault", "wrong", "broken", "undefined behavior", "leak"};
constexpr std::array<std::string_view, 6> refactorWords{"refactor", "clean up", "cleanup", "restructure", "simplify", "rename"};
constexpr std::array<std::string_view, 4> testWords{"test", "coverage", "gtest", "catch2"};
constexpr std::array<std::string_view, 10> acceptanceWords{"done when", "must", "should", "pass", "until", "expect", "acceptance", "so that", "verify", "make sure"};
constexpr std::array<std::string_view, 6> vagueWords{"better", "nicer", "cleaner", "improve", "properly", "good"};

constexpr size_t minimumWords = 6;
constexpr size_t vagueWordLimit = 20;
constexpr size_t maximumWords = 300;

constexpr size_t countWords(std::string_view text) noexcept
{
    size_t words = 0;
    bool insideWord = false;
    for(const char character : text)
    {
        const bool isSpace = character == ' ' || character == '\n' || character == '\t' || character == '\r';
        words += !isSpace && !insideWord;
        insideWord = !isSpace;
    }
    return words;
}

static_assert(countWords("make the order book faster") == 5);
static_assert(countWords("  ") == 0);

bool hasDigit(std::string_view text) noexcept
{
    return std::ranges::any_of(text, [](char character) { return std::isdigit(static_cast<unsigned char>(character)) != 0; });
}

std::string_view fileNameOf(std::string_view path) noexcept
{
    const size_t slash = path.find_last_of('/');
    return slash == std::string_view::npos ? path : path.substr(slash + 1);
}

std::string lowerCopy(std::string_view text)
{
    std::string lowered(text);
    for(char& character : lowered)
        character = asciiLower(character);
    return lowered;
}

bool isSourceFile(std::string_view name, const LintContext& context)
{
    if(context.extensions.empty())
        return hasSourceExtension(name);
    return std::ranges::any_of(context.extensions, [name](const std::string& extension) { return name.ends_with(extension); });
}

// "C++23" -> "c++", "Python 3.12" -> "python", "Go 1.22" -> "go".
std::string languageWord(std::string_view label)
{
    std::string word;
    for(const char character : label)
    {
        const bool partOfName = std::isalpha(static_cast<unsigned char>(character)) != 0 || character == '+' || character == '#';
        if(!partOfName)
            break;
        word.push_back(asciiLower(character));
    }
    return word;
}

// Whole-word search, so "go" does not match "good".
bool containsWord(std::string_view text, std::string_view word)
{
    const std::string lowered = lowerCopy(text);
    for(size_t position = lowered.find(word); position != std::string::npos; position = lowered.find(word, position + 1))
    {
        const bool startsWord = position == 0 || std::isalnum(static_cast<unsigned char>(lowered[position - 1])) == 0;
        const size_t end = position + word.size();
        const bool endsWord = end >= lowered.size() || std::isalpha(static_cast<unsigned char>(lowered[end])) == 0;
        if(startsWord && endsWord)
            return true;
    }
    return false;
}

std::vector<std::string> languageLabels(const LintContext& context)
{
    if(!context.languages.empty())
        return context.languages;
    if(!context.cxxStandard.empty())
        return {"C++" + context.cxxStandard};
    return {};
}

bool mentionsCodeLocation(std::string_view prompt, const LintContext& context)
{
    if(prompt.find("::") != std::string_view::npos || prompt.find('/') != std::string_view::npos)
        return true;

    // Any token that ends in a source extension counts as a file reference.
    size_t position = 0;
    while(position < prompt.size())
    {
        const size_t end = prompt.find_first_of(" \n\t,;:()", position);
        const std::string_view token = prompt.substr(position, end == std::string_view::npos ? std::string_view::npos : end - position);
        if(token.find('.') != std::string_view::npos && isSourceFile(token, context))
            return true;
        if(end == std::string_view::npos)
            break;
        position = end + 1;
    }

    return std::ranges::any_of(context.knownFiles, [prompt](const std::string& file)
    {
        return containsInsensitive(prompt, lowerCopy(fileNameOf(file)));
    });
}

// "order book" in the prompt matches src/order_book.cpp.
std::string guessTargetFile(std::string_view prompt, const LintContext& context)
{
    for(const std::string& file : context.knownFiles)
    {
        const std::string_view name = fileNameOf(file);
        if(!isSourceFile(name, context) || name.ends_with(".md") || name.ends_with(".txt") || name.ends_with(".cmake"))
            continue;

        std::string stem = lowerCopy(name.substr(0, name.find('.')));
        for(char& character : stem)
        {
            if(character == '_' || character == '-')
                character = ' ';
        }
        if(stem.size() >= 4 && containsInsensitive(prompt, stem))
            return file;
    }
    return {};
}

} // namespace

TaskKind classifyTask(std::string_view prompt) noexcept
{
    if(containsAny(prompt, optimizeWords))
        return TaskKind::Optimize;
    if(containsAny(prompt, bugFixWords))
        return TaskKind::BugFix;
    if(containsAny(prompt, refactorWords))
        return TaskKind::Refactor;
    if(containsAny(prompt, testWords))
        return TaskKind::Tests;
    return TaskKind::General;
}

std::vector<LintIssue> lintPrompt(std::string_view prompt, const LintContext& context)
{
    std::vector<LintIssue> issues;
    const size_t words = countWords(prompt);
    const TaskKind kind = classifyTask(prompt);

    if(words < minimumWords)
        issues.push_back({"too-short", LintSeverity::Warning, "The prompt is very short. Say what should change and what the result should be.", {}});

    if(!mentionsCodeLocation(prompt, context))
    {
        const std::string guess = guessTargetFile(prompt, context);
        const std::string suggestion = guess.empty() ? std::string("Target: <file or function>.") : "Target: " + guess + ".";
        issues.push_back({"no-target", LintSeverity::Warning, "Name the files or functions to change, so the agent does not search the whole project.", suggestion});
    }

    const bool hasMetric = hasDigit(prompt) || prompt.find('%') != std::string_view::npos || containsInsensitive(prompt, "benchmark");
    if(kind == TaskKind::Optimize && !hasMetric)
        issues.push_back({"optimize-without-metric", LintSeverity::Warning, "An optimization needs a measurable goal, otherwise the agent cannot tell when it is done.",
            "Done when the relevant benchmark improves by at least 10% and all tests pass."});
    else if(!containsAny(prompt, acceptanceWords))
        issues.push_back({"no-acceptance", LintSeverity::Warning, "Add an acceptance criterion: how will you know the task is finished?",
            "Done when the project builds without warnings and all tests pass."});

    const std::vector<std::string> labels = languageLabels(context);
    const bool namesLanguage = std::ranges::any_of(labels, [prompt](const std::string& label)
    {
        const std::string word = languageWord(label);
        return !word.empty() && containsWord(prompt, word);
    });
    if(!labels.empty() && !namesLanguage)
    {
        std::string versions;
        for(const std::string& label : labels)
        {
            if(!versions.empty())
                versions += " and ";
            versions += label;
        }
        issues.push_back({"no-version", LintSeverity::Info, "State the language version so the agent uses the right features.",
            "Use " + versions + " and keep the public API unchanged."});
    }

    // "improves by 10%" is precise; "improve it" is not. Vague words only count without a measurable goal.
    if(words < vagueWordLimit && !hasMetric && containsAny(prompt, vagueWords))
        issues.push_back({"vague", LintSeverity::Info, "Words like \"better\" or \"improve\" leave the goal open. Say what should be different.", {}});

    if(words > maximumWords)
        issues.push_back({"too-long", LintSeverity::Info, "Long prompts are resent on every turn. Split independent tasks into separate agents.", {}});

    return issues;
}

} // namespace agentcore
