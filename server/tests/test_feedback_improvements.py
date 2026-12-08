# ruff: noqa: F401,F811
import hashlib

import pytest
from test_feedback_ai import feedback_env
from test_feedback_ai_jobs import saved_job
from test_public_content_source import sealed
from test_site_budget import control

from research_workbench import feedback_improvements as improvements
from research_workbench.feedback_store import FeedbackError


def body():
    return dict(
        guidance="每个结论明确标注证据。",
        hypothesis="减少无依据概括",
        taskId="daily-summary:bound",
        baselineVersion="a" * 40,
    )


def test_draft_edit_approval_export_and_conflicts(saved_job):
    ai, _, job, _ = saved_job

    def call():
        pass

    assert improvements.read(ai, "reviewer", job["id"], call)["version"] == 0
    first = improvements.change(ai, "reviewer", job["id"], 0, body(), call)
    assert first["status"] == "draft" and not first["published"]
    with pytest.raises(FeedbackError, match="approval_required"):
        improvements.export(ai, "reviewer", job["id"], call)
    improvements.change(ai, "reviewer", job["id"], 1, None, call, approve=True)
    packet = improvements.export(ai, "reviewer", job["id"], call)
    assert packet["evaluationStatus"] == "not_run"
    assert packet["status"] == "approved_not_published"
    assert (
        packet["artifact"]["sha256"]
        == hashlib.sha256(packet["artifact"]["content"].encode()).hexdigest()
    )
    with pytest.raises(FeedbackError, match="feedback_conflict"):
        improvements.change(ai, "reviewer", job["id"], 1, body(), call)
    assert improvements.change(ai, "reviewer", job["id"], 2, body(), call)["status"] == "draft"


def test_source_change_cascades_draft_and_rejects_foreign_reviewer(saved_job):
    ai, _, job, _ = saved_job
    improvements.change(ai, "reviewer", job["id"], 0, body(), lambda: None)
    with pytest.raises(FeedbackError, match="not_found"):
        improvements.read(ai, "other", job["id"], lambda: None)
    ai.store.change("owner", job["feedbackId"], 1, "withdraw")
    with pytest.raises(FeedbackError):
        improvements.read(ai, "reviewer", job["id"], lambda: None)
    with ai.store.transaction() as db:
        assert db.execute("SELECT count(*) FROM feedback_improvements").fetchone()[0] == 0
