// Link RayLink's offline cases without starting any of its network test sessions.
// test_util.h and all test cases are supplied by the separately pinned source trees.
#include "test_util.h"
#include <iostream>

namespace t {
std::vector<TestCase>& registry() {
    static std::vector<TestCase> cases;
    return cases;
}
int& failures_in_test() {
    static int count;
    return count;
}
void report_failure(const char* file, int line, const std::string& what) {
    ++failures_in_test();
    std::cerr << file << ':' << line << ' ' << what << '\n';
}
}

int replay_squad();
int main(int argc, char** argv) {
    if (argc == 2 && std::string(argv[1]) == "--squad") return replay_squad();
    if (argc != 1) return 2;
    size_t failed = 0;
    for (auto& c : t::registry()) {
        t::failures_in_test() = 0;
        try { c.fn(); }
        catch (const t::Abort&) { ++t::failures_in_test(); }
        catch (const std::exception& ex) { t::report_failure(c.name, 0, ex.what()); }
        catch (...) { t::report_failure(c.name, 0, "unexpected exception"); }
        std::cout << (t::failures_in_test() ? "FAIL " : "PASS ") << c.name << std::endl;
        if (t::failures_in_test()) ++failed;
    }
    std::cout << "RayLink reference: " << t::registry().size() << " cases, " << failed << " failed\n";
    return failed || t::registry().empty() ? 1 : 0;
}
