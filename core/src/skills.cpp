#include "agentcore/skills.hpp"

#include <algorithm>
#include <fstream>
#include <sstream>

namespace agentcore
{

namespace
{

namespace fs = std::filesystem;

std::optional<std::string> readTextFile(const fs::path& path)
{
    std::ifstream stream(path, std::ios::binary);
    if(!stream)
        return std::nullopt;
    std::ostringstream content;
    content << stream.rdbuf();
    return std::move(content).str();
}

bool writeTextFile(const fs::path& path, std::string_view content)
{
    std::error_code error;
    fs::create_directories(path.parent_path(), error);
    std::ofstream stream(path, std::ios::binary | std::ios::trunc);
    if(!stream)
        return false;
    stream.write(content.data(), static_cast<std::streamsize>(content.size()));
    return static_cast<bool>(stream);
}

fs::path skillPath(const fs::path& projectRoot, std::string_view id)
{
    return projectRoot / ".claude" / "skills" / std::string(id) / "SKILL.md";
}

} // namespace

std::string renderSkillFile(const SkillTemplate& skill)
{
    std::string content;
    content.reserve(skill.body.size() + 256);
    content += "---\nname: ";
    content += skill.id;
    content += "\ndescription: ";
    content += skill.description;
    content += "\n---\n\n";
    content += skill.body;
    content += '\n';
    content += generatedMarker;
    content += '\n';
    return content;
}

std::string renderManagedBlock(const std::vector<const SkillTemplate*>& enabledSkills, const ProjectFacts& facts)
{
    if(enabledSkills.empty() && facts.cxxStandard.empty() && facts.compiler.empty())
        return {};

    std::string block = "## Project rules\n\n";
    if(!facts.cxxStandard.empty())
        block += "- Language standard: C++" + facts.cxxStandard + "\n";
    if(!facts.compiler.empty())
        block += "- Compiler: " + facts.compiler + "\n";
    for(const SkillTemplate* skill : enabledSkills)
    {
        block += "- ";
        block += skill->memoryLine;
        block += " (.claude/skills/";
        block += skill->id;
        block += "/SKILL.md)\n";
    }
    return block;
}

std::string updateManagedBlock(std::string_view document, std::string_view blockBody)
{
    std::string replacement;
    if(!blockBody.empty())
    {
        replacement.reserve(blockBody.size() + managedBlockBegin.size() + managedBlockEnd.size() + 2);
        replacement += managedBlockBegin;
        replacement += '\n';
        replacement += blockBody;
        if(!blockBody.ends_with('\n'))
            replacement += '\n';
        replacement += managedBlockEnd;
    }

    const size_t begin = document.find(managedBlockBegin);
    if(begin == std::string_view::npos)
    {
        if(replacement.empty())
            return std::string(document);

        std::string result(document);
        if(!result.empty() && !result.ends_with('\n'))
            result += '\n';
        if(!result.empty())
            result += '\n';
        result += replacement;
        result += '\n';
        return result;
    }

    size_t end = document.find(managedBlockEnd, begin);
    if(end == std::string_view::npos)
    {
        // Orphaned begin marker: replace only that line, never the user's text after it.
        end = document.find('\n', begin);
        end = end == std::string_view::npos ? document.size() : end;
    }
    else
        end += managedBlockEnd.size();

    std::string result(document.substr(0, begin));
    result += replacement;
    std::string_view tail = document.substr(end);
    if(replacement.empty() && tail.starts_with('\n'))
        tail.remove_prefix(1);
    result += tail;
    return result;
}

std::optional<SkillApplyResult> applySkills(const std::filesystem::path& projectRoot, const std::vector<std::string>& enabledIds, const ProjectFacts& facts, std::string& error)
{
    std::error_code fileError;
    if(!fs::is_directory(projectRoot, fileError))
    {
        error = "Project folder does not exist: " + projectRoot.string();
        return std::nullopt;
    }
    for(const std::string& id : enabledIds)
    {
        if(findSkill(id) == nullptr)
        {
            error = "Unknown skill: " + id;
            return std::nullopt;
        }
    }

    SkillApplyResult result;
    std::vector<const SkillTemplate*> enabledSkills;

    for(const SkillTemplate& skill : skillCatalog)
    {
        const bool enabled = std::ranges::find(enabledIds, skill.id) != enabledIds.end();
        const fs::path path = skillPath(projectRoot, skill.id);
        const std::optional<std::string> existing = readTextFile(path);
        const std::string rendered = renderSkillFile(skill);
        const bool userOwned = existing && existing->find(generatedMarker) == std::string::npos;

        if(enabled)
        {
            enabledSkills.push_back(&skill);
            if(userOwned)
            {
                result.keptModifiedFiles.push_back(path.generic_string());
                continue;
            }
            if(existing == rendered)
                continue;
            if(!writeTextFile(path, rendered))
            {
                error = "Cannot write " + path.string();
                return std::nullopt;
            }
            result.writtenFiles.push_back(path.generic_string());
            continue;
        }

        if(!existing)
            continue;
        // Only files we generated and nobody edited are removed.
        if(*existing != rendered)
        {
            result.keptModifiedFiles.push_back(path.generic_string());
            continue;
        }
        fs::remove(path, fileError);
        fs::remove(path.parent_path(), fileError); // succeeds only when the folder is empty
        result.removedFiles.push_back(path.generic_string());
    }

    // Claude agents read CLAUDE.md, Codex reads AGENTS.md: both get the same managed block.
    const std::string blockBody = renderManagedBlock(enabledSkills, facts);
    for(const auto& [fileName, changed] : {std::pair<std::string_view, bool*>{"CLAUDE.md", &result.claudeMdChanged}, {"AGENTS.md", &result.agentsMdChanged}})
    {
        const fs::path path = projectRoot / fileName;
        const std::string oldDocument = readTextFile(path).value_or(std::string());
        const std::string newDocument = updateManagedBlock(oldDocument, blockBody);
        if(newDocument == oldDocument)
            continue;
        if(!writeTextFile(path, newDocument))
        {
            error = "Cannot write " + path.string();
            return std::nullopt;
        }
        *changed = true;
    }
    return result;
}

std::vector<std::string> installedSkills(const std::filesystem::path& projectRoot)
{
    std::vector<std::string> ids;
    std::error_code error;
    for(const SkillTemplate& skill : skillCatalog)
    {
        if(fs::exists(skillPath(projectRoot, skill.id), error))
            ids.emplace_back(skill.id);
    }
    return ids;
}

} // namespace agentcore
