"""Recover source cards from existing durable events, never from answer prose."""

import json

from .sse import AgentRuntimeError, TurnRuntimeState


def restore_links(service, owner, session, message, *, records=None):
    from .engine import SkillContext, public_url

    result = {"citations": [], "references": []}
    if message.get("source_redacted") or not message.get("turn_id"):
        return result
    turn_id, session_id = message["turn_id"], session["session_id"]
    state = TurnRuntimeState(turn_id, owner, session_id, 0)
    context = SkillContext(service.skills, state)
    with service.kb_store.connection(owner) as db:
        if records is None:
            events = [
                dict(row)
                for row in db.execute(
                    "SELECT * FROM agent_turn_events WHERE turn_id=? AND event_type='citation.attached' ORDER BY seq",
                    (turn_id,),
                )
            ]
            meta = service.journal.metadata(db, turn_id)
        else:
            events = [
                r["row"]
                for r in records
                if r["table"] == "agent_turn_events"
                and r["row"]["turn_id"] == turn_id
                and r["row"]["event_type"] == "citation.attached"
            ]
            meta = next(
                (
                    json.loads(r["row"]["output_json"] or "{}")
                    for r in records
                    if r["table"] == "agent_tool_calls"
                    and r["row"]["call_id"] == turn_id + ":runtime"
                ),
                {},
            )
        if message["role"] == "user":
            for chip in meta.get("request", {}).get("references", []):
                try:
                    result["references"].extend(
                        service.references.resolve(owner, [chip], context=context, resolved=True)
                    )
                except (AgentRuntimeError, ValueError, TypeError, KeyError):
                    continue
        else:
            for event in events:
                try:
                    payload = json.loads(event["payload_json"])
                    if not payload or payload.get("messageId") != message["message_id"]:
                        continue
                    if records is None:
                        service.journal.event_provenance(db, turn_id, event)
                    else:
                        service.journal.verify_sources(
                            owner,
                            json.loads(event["source_refs_json"]),
                            retained_source_ids=meta.get("retainedEvents", {}).get(
                                str(event["seq"]), []
                            ),
                            session_id=session_id,
                            db=db,
                        )
                    # Public targets are only issued by the verified publication
                    # adapter; their fixed source identity is checked above.
                    if "url" in payload:
                        public_url(payload["url"])
                    elif "publicTarget" not in payload:
                        service.validate_citation(state, {"resourceId": payload["resourceId"]})
                    result["citations"].append(
                        {
                            key: payload[key]
                            for key in (
                                "messageId",
                                "citationId",
                                "resourceId",
                                "url",
                                "title",
                                "publicTarget",
                            )
                            if key in payload
                        }
                    )
                except (AgentRuntimeError, ValueError, TypeError, KeyError):
                    continue
    return result
