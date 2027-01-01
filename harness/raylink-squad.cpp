// Offline interoperability check. The checkpoint bytes stay opaque to the upstream ledger.
#include "srv/coop_xfer.h"
#include <iostream>
#include <stdexcept>
#include <string>

namespace {
using namespace coop::xfer;
using State = std::vector<uint8_t>;
void check(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}
Packet expect(std::vector<Packet> packets, Op action) {
    check(packets.size() == 1 && packets.front().op == action, "unexpected transfer result");
    return std::move(packets.front());
}
void replay(uint16_t id, const State& live, const State& casualty, bool interrupt) {
    Ledger world;
    Holder source(world.register_server()), destination(world.register_server());
    world.add_world_object(id, live);
    uint64_t now = 100;
    auto take = [&](Holder& worker, const State& evidence) {
        const auto request = expect(worker.want_online(id, ++now), Op::TakeReq);
        const auto grant = expect(world.on_packet(request, ++now), Op::Grant);
        check(!world.world_authors(id) && world.frozen(id), "world continued during a grant");
        check(!world.world_update(id, live), "stale world write accepted");
        const auto commit = expect(worker.on_packet(grant, ++now), Op::TakeCommit);
        const auto done = expect(world.on_packet(commit, ++now), Op::Done);
        check(worker.on_packet(done, ++now).empty(), "grant unfinished");
        check(worker.authors(id) && worker.state(id) && *worker.state(id) == evidence,
              "worker did not receive the exact squad state");
        check(world.owner_count(id) == 1 && world.owner(id) == worker.self(), "ambiguous owner");
    };
    take(source, live);
    const auto prepare = expect(source.want_offline(id, casualty, ++now), Op::ReleasePrepare);
    const auto ack = expect(world.on_packet(prepare, ++now), Op::Ack);
    check(source.frozen(id) && !world.world_authors(id), "release left a writer active");
    const auto commit = expect(source.on_packet(ack, ++now), Op::ReleaseCommit);
    check(!source.authors(id), "source retained the squad after acknowledgement");
    if (interrupt) world.server_lost(source.self(), ++now);
    else {
        const auto done = expect(world.on_packet(commit, ++now), Op::Done);
        check(source.on_packet(done, ++now).empty(), "release unfinished");
    }
    check(world.world_authors(id) && world.journal_size() == 0 &&
          world.last_confirmed(id) && *world.last_confirmed(id) == casualty, "release lost the casualty");
    take(destination, casualty);
    const auto generation = world.gen(id);
    world.on_packet(commit, ++now); // delayed or duplicate delivery after reassignment
    check(world.owner(id) == destination.self() && world.gen(id) == generation &&
          world.owner_count(id) == 1 && !world.world_authors(id) &&
          world.last_confirmed(id) && *world.last_confirmed(id) == casualty,
          "late release changed the destination");
}
}

int replay_squad() {
    unsigned id;
    std::string a, b;
    if (!(std::cin >> id) || id == 0 || id >= 65535) return 2;
    std::cin.ignore();
    if (!std::getline(std::cin,a) || !std::getline(std::cin,b) || a.empty() || b.empty() || a == b) return 2;
    try {
        for (bool interrupted : {false,true})
            replay(static_cast<uint16_t>(id), State(a.begin(),a.end()), State(b.begin(),b.end()), interrupted);
        std::cout << "PASS squad " << id << " normal and interrupted handback with delayed commit\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
