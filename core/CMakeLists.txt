cmake_minimum_required(VERSION 3.25)

# The version is the app's, from app/package.json, so it is changed in one place. project() takes
# only numbers: a pre-release suffix (1.0.0-beta.1) stays in the string the core reports.
set(AGENTCORE_PACKAGE_JSON_PATH "${CMAKE_CURRENT_SOURCE_DIR}/../app/package.json")
file(READ "${AGENTCORE_PACKAGE_JSON_PATH}" AGENTCORE_PACKAGE_JSON)
string(JSON AGENTCORE_VERSION GET "${AGENTCORE_PACKAGE_JSON}" version)
string(REGEX MATCH "^[0-9]+\\.[0-9]+\\.[0-9]+" AGENTCORE_NUMERIC_VERSION "${AGENTCORE_VERSION}")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${AGENTCORE_PACKAGE_JSON_PATH}")
project(agentcore VERSION ${AGENTCORE_NUMERIC_VERSION} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(AGENTCORE_BUILD_TESTS "Build the unit tests" ON)
option(AGENTCORE_BUILD_BENCHMARKS "Build the benchmarks" ON)
option(AGENTCORE_ENABLE_LTO "Enable link-time optimization in release builds" ON)

include(FetchContent)

# Each dependency uses an installed package (vcpkg, system) when one exists, else fetches it.
FetchContent_Declare(nlohmann_json
    URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
    DOWNLOAD_EXTRACT_TIMESTAMP ON
    FIND_PACKAGE_ARGS NAMES nlohmann_json)
FetchContent_MakeAvailable(nlohmann_json)

# pugixml reads the JUnit XML reports that test runners of most languages write.
FetchContent_Declare(pugixml
    GIT_REPOSITORY https://github.com/zeux/pugixml.git
    GIT_TAG v1.14
    GIT_SHALLOW ON
    FIND_PACKAGE_ARGS NAMES pugixml)
set(PUGIXML_INSTALL OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(pugixml)
if(NOT TARGET pugixml::pugixml AND TARGET pugixml)
    add_library(pugixml::pugixml ALIAS pugixml)
endif()

include(cmake/EmbedProfiles.cmake)
set(AGENTCORE_GENERATED_PROFILES "${CMAKE_CURRENT_BINARY_DIR}/generated/builtin_profiles.cpp")
agentcore_embed_profiles("${AGENTCORE_GENERATED_PROFILES}")

# Warnings are errors for our own code only. The binary is distributed to many
# machines, so we do not use -march=native: SIMD paths are selected at runtime.
function(agentcore_set_warnings target)
    if(MSVC)
        target_compile_options(${target} PRIVATE /W4 /WX /permissive- /utf-8 /Zc:__cplusplus)
    else()
        target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Werror)
    endif()
endfunction()

add_library(agentcore_lib STATIC
    src/text_scan.cpp
    src/project_scan.cpp
    src/forecast.cpp
    src/prompt_lint.cpp
    src/diagnostics.cpp
    src/benchmark_compare.cpp
    src/skills.cpp
    src/profiles.cpp
    src/reports.cpp
    src/protocol.cpp
    "${AGENTCORE_GENERATED_PROFILES}")
target_include_directories(agentcore_lib PUBLIC include)
target_compile_definitions(agentcore_lib PUBLIC AGENTCORE_VERSION="${AGENTCORE_VERSION}")
target_link_libraries(agentcore_lib PUBLIC nlohmann_json::nlohmann_json PRIVATE pugixml::pugixml)
agentcore_set_warnings(agentcore_lib)

find_package(Threads REQUIRED)
target_link_libraries(agentcore_lib PUBLIC Threads::Threads)

add_executable(agentcore tools/main.cpp)
target_link_libraries(agentcore PRIVATE agentcore_lib)
agentcore_set_warnings(agentcore)

if(AGENTCORE_ENABLE_LTO)
    include(CheckIPOSupported)
    check_ipo_supported(RESULT lto_supported OUTPUT lto_message)
    # Clang LTO objects are LLVM bitcode, which GNU ld cannot read: link with lld or skip LTO.
    if(lto_supported AND CMAKE_CXX_COMPILER_ID MATCHES "Clang" AND NOT MSVC)
        find_program(AGENTCORE_LLD NAMES ld.lld)
        if(AGENTCORE_LLD)
            target_link_options(agentcore_lib INTERFACE $<$<CONFIG:Release>:-fuse-ld=lld>)
            target_link_options(agentcore PRIVATE $<$<CONFIG:Release>:-fuse-ld=lld>)
        else()
            message(STATUS "agentcore: lld not found, building without LTO")
            set(lto_supported OFF)
        endif()
    endif()
    if(lto_supported)
        set_property(TARGET agentcore_lib agentcore PROPERTY INTERPROCEDURAL_OPTIMIZATION_RELEASE ON)
    endif()
endif()

if(AGENTCORE_BUILD_TESTS)
    FetchContent_Declare(googletest
        GIT_REPOSITORY https://github.com/google/googletest.git
        GIT_TAG v1.15.2
        GIT_SHALLOW ON
        FIND_PACKAGE_ARGS NAMES GTest)
    set(gtest_force_shared_crt ON CACHE BOOL "" FORCE)
    set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
    FetchContent_MakeAvailable(googletest)

    enable_testing()
    add_executable(agentcore_tests
        tests/text_scan_test.cpp
        tests/project_scan_test.cpp
        tests/forecast_test.cpp
        tests/prompt_lint_test.cpp
        tests/diagnostics_test.cpp
        tests/benchmark_compare_test.cpp
        tests/skills_test.cpp
        tests/protocol_test.cpp
        tests/profiles_test.cpp
        tests/reports_test.cpp)
    target_link_libraries(agentcore_tests PRIVATE agentcore_lib GTest::gtest_main)
    agentcore_set_warnings(agentcore_tests)
    include(GoogleTest)
    gtest_discover_tests(agentcore_tests)
endif()

if(AGENTCORE_BUILD_BENCHMARKS)
    FetchContent_Declare(googlebenchmark
        GIT_REPOSITORY https://github.com/google/benchmark.git
        GIT_TAG v1.9.1
        GIT_SHALLOW ON
        FIND_PACKAGE_ARGS NAMES benchmark)
    set(BENCHMARK_ENABLE_TESTING OFF CACHE BOOL "" FORCE)
    set(BENCHMARK_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
    FetchContent_MakeAvailable(googlebenchmark)

    add_executable(agentcore_bench bench/core_bench.cpp)
    target_link_libraries(agentcore_bench PRIVATE agentcore_lib benchmark::benchmark)
endif()
