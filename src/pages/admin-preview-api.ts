import { WorkbenchError, type WorkbenchApi, type Member, type AdminRecord, type ResearchFilters, type AuditItem } from "./workbench-api";

/** Only in-memory mock methods. Unknown operations fail closed, never fall back to fetch. */
export function createAdminPreviewApi() {
  const now = new Date().toISOString();
  const member = (id: string, username: string, admin = false): Member => ({
    user_id: id, username, display_name: username, auth_provider: "local", github_id: null, github_login: null,
    is_admin: admin, role: admin ? "admin" : "researcher", status: "active", daily_generation_limit: 10,
    active_job_limit: 2, created_at: Date.now() / 1000, last_login_at: Date.now() / 1000,
  });
  let members = [member("demo-admin", "preview-admin", true), member("demo-reader", "demo-researcher")];
  const records: AdminRecord[] = [{id:"demo-record", userId:"demo-reader", username:"demo-researcher", studyId:"demo-study",
    studyName:"模拟研究项目", number:1, query:"KV Cache 压缩方案有哪些？（模拟记录）", days:7,
    status:"queued", stage:"queued", createdAt:now, updatedAt:now}];
  let events: AuditItem[] = [{id:"demo-event", actorType:"member", actorUserId:"demo-admin", actorUsername:"preview-admin",
    action:"member.update", targetUserId:"demo-reader", targetUsername:"demo-researcher", createdAt:now, result:"success"}];
  const unsupported = async () => { throw new WorkbenchError("此操作未提供模拟数据；演示不会连接真实后台。", "preview_unsupported"); };
  const filter = (filters: ResearchFilters = {}) => records.filter(r => (!filters.userId || r.userId === filters.userId)
    && (!filters.studyId || r.studyId === filters.studyId) && (!filters.status || r.status === filters.status)
    && (!filters.from || r.createdAt >= filters.from) && (!filters.until || r.createdAt < filters.until));
  const methods: Partial<WorkbenchApi> = {
    members: async (offset = 0) => ({items: structuredClone(members.slice(offset, offset + 100))}),
    updateMember: async (id, patch) => {
      const row = members.find(m => m.user_id === id);
      if (!row) throw new WorkbenchError("模拟成员不存在。", "preview_missing");
      if (row.is_admin && patch.status === "disabled") throw new WorkbenchError("不能停用最后一位管理员。", "last_admin");
      const clean = {status: patch.status ?? row.status, daily_generation_limit: patch.daily_generation_limit ?? row.daily_generation_limit,
        active_job_limit: patch.active_job_limit ?? row.active_job_limit};
      if (!["active","disabled"].includes(clean.status) || !Number.isInteger(clean.daily_generation_limit)
        || clean.daily_generation_limit < 0 || clean.daily_generation_limit > 100000 || !Number.isInteger(clean.active_job_limit)
        || clean.active_job_limit < 1 || clean.active_job_limit > 100) throw new WorkbenchError("配额或状态无效。", "input_invalid");
      members = members.map(m => m.user_id === id ? {...m,...clean} : m);
      events = [{id:crypto.randomUUID(),actorType:"member",actorUserId:"demo-admin",actorUsername:"preview-admin",
        targetUserId:id,targetUsername:row.username,action:"member.update",createdAt:new Date().toISOString(),result:"success"},...events];
      return structuredClone(members.find(m => m.user_id === id)!);
    },
    resolveMember: unsupported,
    queue: async (offset = 0) => ({items: offset ? [] : [{id:"demo-record",studyId:"demo-study",ownerUserId:"demo-reader",
      username:"demo-researcher",status:"queued",stage:"queued",createdAt:now,waitSeconds:20}],offset,total:1,limit:20}),
    adminUsage: async day => ({day,items:members.map(m => ({userId:m.user_id,username:m.username,
      usage:{accepted:3,charged:2,refunded:1,succeeded:2,failed:1}}))}),
    audit: async (offset = 0, _signal, filters = {}) => {
      const rows = events.filter(e => (!filters.action || e.action === filters.action)
        && (!filters.actor || e.actorUserId === filters.actor) && (!filters.target || e.targetUserId === filters.target)
        && (!filters.result || e.result === filters.result) && (!filters.from || e.createdAt! >= filters.from)
        && (!filters.until || e.createdAt! < filters.until));
      return {items:structuredClone(rows.slice(offset, offset + 50)),total:rows.length};
    },
    adminRecords: async filters => ({items:structuredClone(filter(filters))}),
    adminRecord: async id => { const row=records.find(r => r.id === id); if (!row) throw new WorkbenchError("模拟记录不存在。"); return structuredClone(row); },
    adminReports: async () => ({items:[]}),
    adminReport: unsupported,
    adminReportFile: unsupported,
  };
  // No live WorkbenchApi instance exists, including on unsupported methods.
  const client = new Proxy(methods, {get: (target, key) => Object.hasOwn(target, key) ? Reflect.get(target,key) : unsupported}) as WorkbenchApi;
  return {id:crypto.randomUUID(),client};
}
