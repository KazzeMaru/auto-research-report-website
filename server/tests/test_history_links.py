import json

import pytest
import test_agent_runtime_and_sse as harness

from research_workbench.agent_runtime.sse import REPLAY_SECONDS

env = harness.env
OWNER = harness.OWNER


def prepare(env):
    row = harness.reserve(env)
    runtime = harness.service(env)
    message = row["turn_id"] + ":assistant"
    env.kb.append_message(
        OWNER, row["session_id"], "Answer", turn_id=row["turn_id"], message_id=message
    )
    runtime.journal.append(
        OWNER,
        row["turn_id"],
        "citation.attached",
        {"messageId": message, "citationId": "citation-one", "url": "https://example.com/paper"},
    )
    return runtime, row


def test_history_restores_citations_after_reopen_and_expired_replay(env):
    runtime, row = prepare(env)
    assert (
        runtime.session_detail(OWNER, row["session_id"])["messages"][0]["citations"][0]["url"]
        == "https://example.com/paper"
    )
    env.clock.now += REPLAY_SECONDS + 10
    runtime.journal.append(
        OWNER, row["turn_id"], "message.delta", {"messageId": "later", "text": "later"}
    )
    reopened = harness.service(env)
    assert (
        reopened.session_detail(OWNER, row["session_id"])["messages"][0]["citations"][0][
            "citationId"
        ]
        == "citation-one"
    )


def test_history_rejects_scrubbed_event_and_cross_owner(env):
    runtime, row = prepare(env)
    with pytest.raises(Exception):
        runtime.session_detail(harness.OTHER, row["session_id"])
    with env.kb.transaction(OWNER) as db:
        db.execute(
            "UPDATE agent_turn_events SET payload_json='{}' WHERE turn_id=?", (row["turn_id"],)
        )
    assert runtime.session_detail(OWNER, row["session_id"])["messages"][0]["citations"] == []


def test_history_rechecks_event_sources_even_if_message_has_no_refs(env):
    harness.add_report(env)
    runtime, row = prepare(env)
    with env.kb.transaction(OWNER) as db:
        db.execute(
            "UPDATE agent_turn_events SET source_refs_json=? WHERE turn_id=?",
            (json.dumps([harness.REPORT]), row["turn_id"]),
        )
        db.execute("UPDATE kb_sources SET state='deleted' WHERE source_key=?", (harness.REPORT,))
    assert runtime.session_detail(OWNER, row["session_id"])["messages"][0]["citations"] == []
