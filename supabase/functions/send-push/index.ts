import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3";
import { runClassCheckinReminders } from "./classCheckinCron.ts";
import { fetchAllPages } from "../_shared/fetchAllPages.ts";
import {
  findCurrentRotationWeekSlot,
  rotationWeekRangeForSlot,
  schoolYearMonths,
  yearMonthFirstDay,
} from "../_shared/gear/itemRotation.js";
import { schoolYearStartYear } from "../_shared/gear/lessonPlan.js";
import { buildRotationGearGaps } from "../_shared/gear/teacherRotationRentalStatus.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-consultation-push-secret, x-push-webhook-secret",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function formatItemList(names) {
  const list = (names || []).filter(Boolean);
  if (!list.length) return "교구";
  if (list.length === 1) return list[0];
  return `${list[0]} 외 ${list.length - 1}건`;
}

function formatClassDate(dateStr) {
  const [, m, d] = String(dateStr || "").split("-").map(Number);
  if (!m || !d) return dateStr || "";
  return `${m}월 ${d}일`;
}

/** KST 기준 N일 후 YYYY-MM-DD (0=오늘, 1=내일) */
function kstYmd(addDays = 0) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = fmt.format(new Date());
  const [y, m, d] = today.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + addDays));
  return dt.toISOString().slice(0, 10);
}

function kstTomorrowYmd() {
  return kstYmd(1);
}

function formatKoMonthDay(ymd) {
  const [, m, d] = String(ymd || "").split("-").map(Number);
  if (!m || !d) return ymd || "";
  return `${m}월 ${d}일`;
}

function monthsSpanned(startYmd, endYmd) {
  const months = new Set();
  const [sy, sm] = String(startYmd).split("-").map(Number);
  const [ey, em] = String(endYmd).split("-").map(Number);
  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    months.add(`${y}-${String(m).padStart(2, "0")}-01`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return [...months];
}

/** 대여 기간이 다른 강사 순환 주차와 겹치면 충돌 목록 반환 */
async function findRotationConflictsForRental(adminClient, {
  holderTeacherId,
  itemId,
  itemName,
  startYmd,
  endYmd,
}) {
  if (!holderTeacherId || !startYmd || !endYmd || (!itemId && !itemName)) return [];
  const months = monthsSpanned(startYmd, endYmd);
  const { data: schedules } = await adminClient
    .from("item_rotation_schedule")
    .select("teacher_id, year_month, assigned_letter")
    .in("year_month", months);
  if (!schedules?.length) return [];

  const { data: weeklyLists } = await adminClient.from("item_weekly_lists").select("*");
  const { data: monthWeeks } = await adminClient
    .from("item_rotation_month_weeks")
    .select("*")
    .in("year_month", months);

  const teacherIds = [...new Set(schedules.map((s) => s.teacher_id))];
  const { data: teachers } = await adminClient
    .from("teachers")
    .select("id, name")
    .in("id", teacherIds);
  const teacherMap = new Map((teachers || []).map((t) => [t.id, t.name]));

  const conflicts = [];
  for (const sched of schedules) {
    if (sched.teacher_id === holderTeacherId) continue;
    const assignedRows = (weeklyLists || []).filter((w) => {
      if (w.letter !== sched.assigned_letter) return false;
      if (itemName && w.item_name === itemName) return true;
      return false;
    });
    if (!assignedRows.length) continue;
    const weeksForMonth = (monthWeeks || []).filter((w) => w.year_month === sched.year_month);
    for (const row of assignedRows) {
      const mw = weeksForMonth.find((w) => w.week_number === row.week_number);
      if (!mw) continue;
      const overlaps = startYmd <= mw.week_end_date && endYmd >= mw.week_start_date;
      if (!overlaps) continue;
      conflicts.push({
        teacherId: sched.teacher_id,
        teacherName: teacherMap.get(sched.teacher_id) || "다른 강사",
        weekStart: mw.week_start_date,
        weekEnd: mw.week_end_date,
      });
    }
  }
  return conflicts;
}

function schoolYearStartYear(date = new Date()) {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  return m >= 3 ? y : y - 1;
}

function schoolYearMonths(startYear: number) {
  const months: string[] = [];
  for (let m = 3; m <= 12; m++) months.push(`${startYear}-${String(m).padStart(2, "0")}`);
  months.push(`${startYear + 1}-01`, `${startYear + 1}-02`);
  return months;
}

function yearMonthFirstDay(key: string) {
  return `${String(key).slice(0, 7)}-01`;
}

function normalizeItemName(s: string) {
  return String(s || "").trim().replace(/\s+/g, " ");
}

function parseLocalDay(value: string | null | undefined) {
  if (!value) return null;
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return null;
  return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

function toLocalYmd(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getCalendarWeekRange(date = new Date()) {
  const d = parseLocalDay(date instanceof Date ? toLocalYmd(date) : String(date)) || new Date();
  d.setHours(0, 0, 0, 0);
  const dow = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(d);
  monday.setDate(d.getDate() + diff);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { startYmd: toLocalYmd(monday), endYmd: toLocalYmd(sunday), monday };
}

function isRegularClassSlot(slot: { class_type?: string; label?: string }) {
  const t = String(slot?.class_type || slot?.label || "").trim();
  return t === "정규" || t.includes("정규");
}

function slotEffectiveOn(slot: { effective_from?: string; effective_to?: string; institutions?: any }, ymd: string) {
  const inst = Array.isArray(slot?.institutions) ? slot.institutions[0] : slot?.institutions;
  if (inst?.is_active === false && inst.contract_end_date && ymd > String(inst.contract_end_date).slice(0, 10)) return false;
  if (slot?.effective_from && ymd < slot.effective_from) return false;
  if (slot?.effective_to && ymd > slot.effective_to) return false;
  return true;
}

function normalizeRotationLetter(letter: string | null | undefined) {
  const s = String(letter ?? "").trim().toUpperCase();
  return s || null;
}

function mergeWeeklyItemsForWeek(kgRow: Record<string, unknown> | null | undefined, daycareRow: Record<string, unknown> | null | undefined) {
  const kgName = kgRow?.item_name ? normalizeItemName(String(kgRow.item_name)) : null;
  const dcName = daycareRow?.item_name ? normalizeItemName(String(daycareRow.item_name)) : null;
  if (!kgName && !dcName) return null;
  if (kgName && dcName && kgName === dcName) {
    return { merged: true, item_name: kgName, parts: null as null | Array<{ name: string }> };
  }
  const parts: Array<{ name: string }> = [];
  if (kgName) parts.push({ name: kgName });
  if (dcName) parts.push({ name: dcName });
  return { merged: false, item_name: kgName || dcName, parts };
}

function getWeekItemsForLetter(weeklyLists: Array<Record<string, unknown>>, letter: string, weekNumber: number) {
  const L = normalizeRotationLetter(letter);
  const wn = Number(weekNumber);
  if (!L || !Number.isFinite(wn)) return null;
  const kg = weeklyLists.find((w) =>
    normalizeRotationLetter(String(w.letter)) === L
    && Number(w.week_number) === wn
    && w.target_type === "유치원",
  );
  const daycare = weeklyLists.find((w) =>
    normalizeRotationLetter(String(w.letter)) === L
    && Number(w.week_number) === wn
    && w.target_type === "어린이집",
  );
  return mergeWeeklyItemsForWeek(kg, daycare);
}

function resolveItemIdByName(items: Array<{ id: string; name?: string; alias?: string }>, sheetName: string) {
  const raw = normalizeItemName(sheetName);
  if (!raw) return null;
  const hit = items.find((i) =>
    normalizeItemName(i.name) === raw || normalizeItemName(i.alias) === raw,
  );
  return hit?.id || null;
}

function gearMatchesItem(
  gear: { merged?: boolean; item_name?: string; parts?: Array<{ name: string }> | null },
  itemId: string,
  itemName: string,
  items: Array<{ id: string; name?: string; alias?: string }>,
) {
  const names: string[] = [];
  if (gear.merged && gear.item_name) names.push(gear.item_name);
  else if (gear.parts?.length) names.push(...gear.parts.map((p) => p.name).filter(Boolean));
  else if (gear.item_name) names.push(gear.item_name);

  for (const name of names) {
    const id = resolveItemIdByName(items, name);
    if (id && id === itemId) return true;
    if (itemName && normalizeItemName(name) === normalizeItemName(itemName)) return true;
  }
  return false;
}

function regularSessionsInWeek(
  weeklySlots: Array<Record<string, unknown>>,
  teacherId: string,
  startYmd: string,
  endYmd: string,
) {
  const start = parseLocalDay(startYmd);
  const end = parseLocalDay(endYmd);
  if (!start || !end) return [];

  const sessions: Array<{ ymd: string }> = [];
  const cur = new Date(start);
  while (cur <= end) {
    const ymd = toLocalYmd(cur);
    const dow = cur.getDay();
    for (const slot of weeklySlots) {
      if (slot.teacher_id !== teacherId) continue;
      if (Number(slot.day_of_week) !== dow) continue;
      if (!isRegularClassSlot(slot as { class_type?: string; label?: string })) continue;
      if (!slotEffectiveOn(slot as { effective_from?: string; effective_to?: string }, ymd)) continue;
      sessions.push({ ymd });
    }
    cur.setDate(cur.getDate() + 1);
  }
  return sessions;
}

function findUpcomingRegularClassTeachersForItem(
  ctx: {
    teachers: Array<{ id: string; name?: string; active?: boolean; role?: string }>;
    rotationSchedules: Array<{ teacher_id: string; year_month: string; assigned_letter: string }>;
    weeklyLists: Array<Record<string, unknown>>;
    monthWeeks: Array<{ year_month: string; week_number: number; week_start_date: string; week_end_date: string }>;
    weeklySlotsAll: Array<Record<string, unknown>>;
    items: Array<{ id: string; name?: string; alias?: string }>;
  },
  itemId: string,
  itemName: string,
  excludeTeacherId: string | null,
  now = new Date(),
) {
  const thisWeek = getCalendarWeekRange(now);
  const nextMonday = new Date(thisWeek.monday);
  nextMonday.setDate(nextMonday.getDate() + 7);
  const nextWeek = getCalendarWeekRange(nextMonday);
  const weekRanges = [
    { startYmd: thisWeek.startYmd, endYmd: thisWeek.endYmd },
    { startYmd: nextWeek.startYmd, endYmd: nextWeek.endYmd },
  ];

  const activeTeachers = (ctx.teachers || []).filter(
    (t) => t?.id && t.active !== false && t.role !== "superadmin",
  );
  const seen = new Set<string>();
  const results: Array<{ teacherId: string; teacherName: string }> = [];

  for (const range of weekRanges) {
    const slots = (ctx.monthWeeks || []).filter(
      (w) => w.week_start_date <= range.endYmd && w.week_end_date >= range.startYmd,
    );
    for (const slot of slots) {
      const monthKey = String(slot.year_month || "").slice(0, 7);
      for (const teacher of activeTeachers) {
        if (excludeTeacherId && teacher.id === excludeTeacherId) continue;
        if (seen.has(teacher.id)) continue;

        const sched = (ctx.rotationSchedules || []).find(
          (s) => s.teacher_id === teacher.id && String(s.year_month).startsWith(monthKey),
        );
        const letter = sched?.assigned_letter;
        if (!letter) continue;

        const gear = getWeekItemsForLetter(ctx.weeklyLists, letter, slot.week_number);
        if (!gear || !gearMatchesItem(gear, itemId, itemName, ctx.items)) continue;

        const sessions = regularSessionsInWeek(ctx.weeklySlotsAll, teacher.id, range.startYmd, range.endYmd);
        if (!sessions.length) continue;

        seen.add(teacher.id);
        results.push({ teacherId: teacher.id, teacherName: teacher.name || "—" });
      }
    }
  }

  return results;
}

async function loadRegularClassGuideContext(adminClient) {
  const now = new Date();
  const startYear = schoolYearStartYear(now);
  const ymKeys = schoolYearMonths(startYear).map((m) => yearMonthFirstDay(m));

  const [
    teachersRes,
    itemsRes,
    rotSchedRes,
    weeklyListRes,
    monthWeeksRes,
    weeklySlotsRes,
  ] = await Promise.all([
    adminClient.from("teachers").select("id, name, active, role"),
    adminClient.from("items").select("id, name, alias"),
    adminClient.from("item_rotation_schedule")
      .select("teacher_id, year_month, assigned_letter")
      .in("year_month", ymKeys),
    adminClient.from("item_weekly_lists").select("*"),
    adminClient.from("item_rotation_month_weeks")
      .select("year_month, week_number, week_start_date, week_end_date")
      .in("year_month", ymKeys),
    fetchAllPages(() => adminClient.from("institution_weekly_schedule")
      .select("teacher_id, day_of_week, class_type, label, effective_from, effective_to, institutions(is_active, contract_end_date)")),
  ]);

  if (teachersRes.error) console.warn("[send-push] regular class guide teachers", teachersRes.error.message);
  if (itemsRes.error) console.warn("[send-push] regular class guide items", itemsRes.error.message);

  return {
    teachers: teachersRes.data || [],
    items: itemsRes.data || [],
    rotationSchedules: rotSchedRes.data || [],
    weeklyLists: weeklyListRes.data || [],
    monthWeeks: monthWeeksRes.data || [],
    weeklySlotsAll: weeklySlotsRes.data || [],
  };
}

async function runOverdueReturnReminders(adminClient, vapid) {
  const today = kstYmd(0);
  console.log("[send-push] cron overdue return reminders", { today });

  const { data: rows, error } = await adminClient
    .from("rental_items")
    .select(`
      id,
      due_date,
      item_id,
      items ( name ),
      rental_requests!inner ( teacher_id, dispatch_start, dispatch_end )
    `)
    .in("status", ["rented", "partial_returned"])
    .lt("due_date", today);

  if (error) {
    console.error("[send-push] overdue rental_items query failed", error.message);
    return jsonResponse({ error: error.message }, 500);
  }

  const overdueRows = rows || [];
  let sentSet = new Set();
  if (overdueRows.length) {
    const { data: alreadySent } = await adminClient
      .from("rental_overdue_push_log")
      .select("rental_item_id")
      .eq("remind_date", today)
      .in("rental_item_id", overdueRows.map((r) => r.id));
    sentSet = new Set((alreadySent || []).map((r) => r.rental_item_id));
  }

  // 연체 알림에 대여자 이름을 넣기 위해 이름을 한 번에 조회
  const holderIds = [...new Set(overdueRows.map((r) => r.rental_requests?.teacher_id).filter(Boolean))];
  const holderNameById = new Map();
  if (holderIds.length) {
    const { data: holders } = await adminClient.from("teachers").select("id, name").in("id", holderIds);
    for (const h of holders || []) holderNameById.set(h.id, String(h.name || "").trim());
  }

  const adminIds = await getTodoAdminIds(adminClient);
  const regularClassCtx = overdueRows.length
    ? await loadRegularClassGuideContext(adminClient)
    : null;

  let teacherSent = 0;
  let adminSent = 0;
  let regularClassHintSent = 0;
  let skipped = 0;
  const results = [];

  for (const row of overdueRows) {
    if (sentSet.has(row.id)) {
      skipped += 1;
      continue;
    }
    const teacherId = row.rental_requests?.teacher_id;
    const itemName = row.items?.name || "교구";
    if (!teacherId) continue;

    const dueDate = row.due_date;
    const overdueDays = Math.max(
      0,
      Math.round(
        (Date.parse(`${today}T12:00:00Z`) - Date.parse(`${dueDate}T12:00:00Z`)) / 86400000,
      ),
    );

    const startYmd = row.rental_requests?.dispatch_start || dueDate;
    const endYmd = row.rental_requests?.dispatch_end || dueDate;
    const conflicts = await findRotationConflictsForRental(adminClient, {
      holderTeacherId: teacherId,
      itemId: row.item_id,
      itemName,
      startYmd,
      endYmd,
    });
    // 연체 시점 기준으로도 오늘~due 이후 주차와 겹치는지: due~오늘+30일 확장 검사
    const futureConflicts = await findRotationConflictsForRental(adminClient, {
      holderTeacherId: teacherId,
      itemId: row.item_id,
      itemName,
      startYmd: dueDate,
      endYmd: kstYmd(30),
    });
    const rotationHit = [...conflicts, ...futureConflicts];
    const earliest = rotationHit.sort((a, b) => String(a.weekStart).localeCompare(String(b.weekStart)))[0];

    let teacherBody;
    if (earliest) {
      teacherBody =
        `${itemName}은(는) ${formatKoMonthDay(earliest.weekStart)} ${earliest.teacherName} 선생님 정규수업(순환)에 배정된 교구입니다. 빠른 반납 부탁드립니다`;
    } else {
      teacherBody =
        `${itemName} 반납 기한(${formatKoMonthDay(dueDate)})이 지났습니다. 반납 부탁드립니다`;
    }

    const teacherResult = await deliverPushNotifications(adminClient, vapid, "rental_overdue_reminder", {
      teacherIds: [teacherId],
      title: "반납 기한 초과",
      body: teacherBody,
      url: "/gear",
    });
    teacherSent += teacherResult.sent;

    const notifyAdmins = Boolean(earliest) || overdueDays >= 2;
    let adminResult = { sent: 0 };
    if (notifyAdmins && adminIds.length) {
      const holderName = holderNameById.get(teacherId);
      const holderLabel = holderName ? `대여자 ${holderName}` : "대여자";
      const adminBody = earliest
        ? `[연체·순환충돌] ${itemName} · ${holderLabel} 반납 필요 (순환: ${earliest.teacherName} ${formatKoMonthDay(earliest.weekStart)}~${formatKoMonthDay(earliest.weekEnd)})`
        : `[연체 ${overdueDays}일] ${itemName} · ${holderLabel} · 반납기한 ${formatKoMonthDay(dueDate)}`;
      adminResult = await deliverPushNotifications(adminClient, vapid, "rental_overdue_admin", {
        teacherIds: adminIds.filter((id) => id !== teacherId),
        title: "교구 연체 알림",
        body: adminBody,
        url: "/gear",
      });
      adminSent += adminResult.sent;
    }

    await adminClient.from("rental_overdue_push_log").upsert({
      rental_item_id: row.id,
      remind_date: today,
      sent_at: new Date().toISOString(),
      had_rotation_conflict: Boolean(earliest),
    }, { onConflict: "rental_item_id,remind_date" });

    let regularClassHintTargets = 0;
    if (regularClassCtx) {
      const upcomingTeachers = findUpcomingRegularClassTeachersForItem(
        regularClassCtx,
        row.item_id,
        itemName,
        teacherId,
      );
      regularClassHintTargets = upcomingTeachers.length;
      if (upcomingTeachers.length) {
        const hintBody =
          `${itemName} 반납이 지연되고 있어요. 다음 주 정규수업에 필요하시면 미리 다른 교구를 준비하시는 것도 좋아요`;
        const hintResult = await deliverPushNotifications(
          adminClient,
          vapid,
          "rental_overdue_regular_class_hint",
          {
            teacherIds: upcomingTeachers.map((t) => t.teacherId),
            title: "교구 반납 지연 참고",
            body: hintBody,
            url: "/gear",
          },
        );
        regularClassHintSent += hintResult.sent;
      }
    }

    results.push({
      rental_item_id: row.id,
      item_name: itemName,
      teacher_id: teacherId,
      overdue_days: overdueDays,
      rotation: Boolean(earliest),
      teacher_sent: teacherResult.sent,
      admin_sent: adminResult.sent,
      regular_class_hint_targets: regularClassHintTargets,
    });
  }

  const summary = {
    today,
    overdue: rows?.length ?? 0,
    skipped,
    teacherSent,
    adminSent,
    regularClassHintSent,
    results,
  };
  console.log("[send-push] cron overdue complete", summary);
  return jsonResponse(summary);
}

function maskEndpoint(endpoint: string) {
  if (!endpoint) return "";
  if (endpoint.length <= 48) return endpoint;
  return `${endpoint.slice(0, 48)}…`;
}

async function isItemAdmin(client, userId) {
  const { data } = await client
    .from("teachers")
    .select("role, is_item_admin")
    .eq("id", userId)
    .maybeSingle();
  return data?.role === "superadmin" || data?.is_item_admin === true;
}

async function isScheduleAdmin(client, userId) {
  const { data } = await client
    .from("teachers")
    .select("role")
    .eq("id", userId)
    .maybeSingle();
  return data?.role === "admin" || data?.role === "superadmin";
}

async function getItemAdminIds(client) {
  const { data } = await client
    .from("teachers")
    .select("id")
    .eq("active", true)
    .or("role.eq.superadmin,is_item_admin.eq.true");
  return (data || []).map((row) => row.id);
}

/** 할 일 대상: 스케줄 admin + 교구 관리자 */
async function getTodoAdminIds(client) {
  const { data } = await client
    .from("teachers")
    .select("id")
    .eq("active", true)
    .or("role.eq.superadmin,role.eq.admin,is_item_admin.eq.true");
  return (data || []).map((row) => row.id);
}

async function canManageTodos(client, userId) {
  const { data } = await client
    .from("teachers")
    .select("role, is_item_admin")
    .eq("id", userId)
    .maybeSingle();
  return data?.role === "superadmin"
    || data?.role === "admin"
    || data?.is_item_admin === true;
}

async function getScheduleAdminIds(client) {
  const { data } = await client
    .from("teachers")
    .select("id")
    .eq("active", true)
    .in("role", ["admin", "superadmin"]);
  return (data || []).map((row) => row.id);
}

async function getSuperAdminIds(client) {
  const superAdminEnvId = Deno.env.get("SUPER_ADMIN_ID") ?? "";
  const { data } = await client
    .from("teachers")
    .select("id")
    .eq("active", true)
    .eq("role", "superadmin");
  const ids = new Set((data || []).map((row) => row.id));
  if (superAdminEnvId) ids.add(superAdminEnvId);
  return [...ids];
}

/** 지티 리포트 생성 완료 → 슈퍼관리자 푸시 */
async function runGitiReportReady(adminClient, vapid, payload = {}) {
  const teacherIds = await getSuperAdminIds(adminClient);
  const docUrl = String(payload.doc_url || "/").trim() || "/";
  const period = payload.period_start && payload.period_end
    ? `${payload.period_start}~${payload.period_end}`
    : "";
  const result = await deliverPushNotifications(adminClient, vapid, "giti_report_ready", {
    teacherIds,
    title: "새 지티 리포트가 도착했어요!",
    body: period
      ? `지난 15일(${period}) 사용 통계 리포트가 준비되었습니다.`
      : "지난 15일 사용 통계 리포트가 준비되었습니다.",
    url: docUrl.startsWith("http") ? docUrl : "/",
  });
  console.log("[send-push] giti_report_ready complete", result);
  return jsonResponse(result);
}

function consultationBrandLabel(brand) {
  const normalized = String(brand || "gts")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (
    normalized === "elitecore"
    || normalized === "ec"
    || normalized === "엘리트코어"
    || normalized.includes("elite")
  ) {
    return "엘리트코어";
  }
  return "GTS";
}

/**
 * 정규수업 배정 교구 미대여 알림.
 * mode: preview(일요일 저녁, 다음 주 기준) | monday(월요일 아침) | tuesday(화요일 아침 재확인)
 * - 선생님: 아직 대여하지 않은 배정 교구가 있으면 푸시
 * - 관리자(monday/tuesday): 공지사항(item_admins 대상)에 미대여 현황을 올리고 푸시
 */
async function runGearRentalReminder(adminClient, vapid, payload) {
  const mode = ["preview", "monday", "tuesday"].includes(String(payload?.mode))
    ? String(payload.mode)
    : "monday";
  const today = kstYmd(0);
  // 로컬 getter 가 KST 날짜를 돌려주도록 정오로 만든다 (Edge 런타임은 UTC)
  const base = new Date(`${today}T12:00:00`);
  const startYear = schoolYearStartYear(base);
  const ymKeys = schoolYearMonths(startYear).map((m) => yearMonthFirstDay(m));

  const [teachersRes, schedRes, weeklyRes, weeksRes, itemsRes, reqRes, riRes, retRes, resvRes] = await Promise.all([
    adminClient.from("teachers").select("id, name, role, active").eq("active", true).is("resigned_at", null),
    adminClient.from("item_rotation_schedule").select("year_month, assigned_letter, teacher_id").in("year_month", ymKeys),
    adminClient.from("item_weekly_lists").select("*").order("week_number"),
    adminClient.from("item_rotation_month_weeks").select("*").in("year_month", ymKeys).order("week_number"),
    adminClient.from("items").select("*"),
    fetchAllPages(() => adminClient.from("rental_requests").select("*")),
    fetchAllPages(() => adminClient.from("rental_items").select("*")),
    fetchAllPages(() => adminClient.from("return_requests").select("*")),
    adminClient.from("reservations").select("teacher_id, item_id, status, end_date"),
  ]);
  for (const [label, res] of [
    ["teachers", teachersRes], ["item_rotation_schedule", schedRes], ["item_weekly_lists", weeklyRes],
    ["item_rotation_month_weeks", weeksRes], ["items", itemsRes], ["rental_requests", reqRes],
    ["rental_items", riRes], ["return_requests", retRes],
  ] as const) {
    if (res.error) {
      console.error("[send-push] gear rental reminder load failed", label, res.error.message);
      return jsonResponse({ error: `${label}: ${res.error.message}` }, 500);
    }
  }

  const monthWeeks = weeksRes.data || [];
  // 순환 주차는 일~토 기준이라, 미리 알림은 "다가오는 월요일"이 속한 주차의 교구를 기준으로 한다.
  const upcomingMonday = new Date(base);
  upcomingMonday.setDate(base.getDate() + ((8 - base.getDay()) % 7 || 7));
  const weekSlot = findCurrentRotationWeekSlot(monthWeeks, mode === "preview" ? upcomingMonday : base);
  if (!weekSlot) {
    return jsonResponse({ mode, skipped: "no week slot" });
  }

  const rows = buildRotationGearGaps({
    teachers: teachersRes.data || [],
    schedules: schedRes.data || [],
    weeklyLists: weeklyRes.data || [],
    items: itemsRes.data || [],
    reqs: reqRes.data || [],
    ris: riRes.data || [],
    rets: retRes.data || [],
    reservations: resvRes.error ? [] : (resvRes.data || []),
    weekSlot,
    startYear,
  });
  const gaps = rows.filter((row) => row.missing.length > 0);
  const range = rotationWeekRangeForSlot(weekSlot) || "";
  const nameList = (row) => [...new Set(row.missing.map((m) => m.name).filter(Boolean))].join(", ");

  let teacherSent = 0;
  for (const row of gaps) {
    const names = nameList(row);
    const title = mode === "preview"
      ? "다음 주 교구 대여 안내"
      : mode === "monday"
        ? "이번 주 교구 대여 확인"
        : "교구 대여가 아직이에요";
    const body = mode === "preview"
      ? `${range} 배정 교구: ${names} · 월요일 수업 전에 대여해 주세요`
      : mode === "monday"
        ? `${names} 아직 대여 전이에요. 수업 전에 대여해 주세요`
        : `${names} 아직 대여 전이에요. 관리자에게도 미대여로 안내돼요`;
    const result = await deliverPushNotifications(adminClient, vapid, "cron_gear_rental_reminder", {
      teacherIds: [row.teacherId],
      title,
      body: body.slice(0, 180),
      url: "/gear?page=my-gear-rotation",
      tag: `gear-rental-${mode}-${String(weekSlot.week_start_date || today)}`,
    });
    teacherSent += result.sent || 0;
  }

  let noticeId = null;
  let adminSent = 0;
  if (mode !== "preview" && gaps.length) {
    const noticeTitle = `교구 미대여 현황 · ${range}${mode === "tuesday" ? " (화요일 재확인)" : ""}`;
    const lines = gaps.map((row) => `- ${row.teacherName}: ${nameList(row)}`);
    const noticeBody = `${range} 배정 교구를 아직 대여하지 않은 선생님 ${gaps.length}명\n\n${lines.join("\n")}\n\n선생님들에게는 알림이 발송되었습니다.`;
    const { data: existing } = await adminClient
      .from("notices")
      .select("id")
      .eq("title", noticeTitle)
      .eq("audience_type", "item_admins")
      .limit(1)
      .maybeSingle();
    if (existing?.id) {
      await adminClient.from("notices").update({ body: noticeBody, updated_at: new Date().toISOString() }).eq("id", existing.id);
      noticeId = existing.id;
    } else {
      const { data: inserted, error: insertError } = await adminClient
        .from("notices")
        .insert({
          title: noticeTitle,
          body: noticeBody,
          importance: "important",
          notice_type: "general",
          audience_type: "item_admins",
          author_id: null,
          author_name: "교구 알림",
        })
        .select("id")
        .single();
      if (insertError) {
        console.error("[send-push] gear rental notice insert failed", insertError.message);
      } else {
        noticeId = inserted?.id || null;
      }
    }
    const adminIds = await getItemAdminIds(adminClient);
    const preview = gaps.slice(0, 3).map((row) => row.teacherName).join(", ");
    const more = gaps.length > 3 ? ` 외 ${gaps.length - 3}명` : "";
    const result = await deliverPushNotifications(adminClient, vapid, "cron_gear_rental_reminder", {
      teacherIds: adminIds,
      title: `교구 미대여 ${gaps.length}명`,
      body: `${preview}${more} · 공지사항에서 확인하세요`,
      url: "/gear?page=notices",
      tag: `gear-rental-admin-${mode}-${String(weekSlot.week_start_date || today)}`,
    });
    adminSent = result.sent || 0;
  }

  const summary = {
    mode,
    range,
    teachersChecked: rows.length,
    missingTeachers: gaps.length,
    teacherSent,
    adminSent,
    noticeId,
    gaps: gaps.map((row) => ({ teacher: row.teacherName, missing: nameList(row) })),
  };
  console.log("[send-push] cron_gear_rental_reminder complete", summary);
  return jsonResponse(summary);
}

const SERVICE_ROLE_EVENTS = new Set([
  "cron_gear_rental_reminder",
  "cron_teacher_birthday_reminders",
  "cron_return_due_reminders",
  "cron_overdue_return_reminders",
  "todo_due_today",
  "todo_recurrence_spawn",
  "giti_report_ready",
  "kiosk_rotation_conflict_rent",
  "cron_class_checkin",
  "class_checkin_test",
  "class_incident_test",
  "class_incident_reported",
]);

/** 키오스크에서 순환 배정 선생님 외 대여 시, 배정 선생님에게 참고 알림 */
async function runKioskRotationConflictRent(adminClient, vapid, payload) {
  const teacherIds = [...new Set(
    (Array.isArray(payload?.teacher_ids) ? payload.teacher_ids : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean),
  )];
  if (!teacherIds.length) {
    return jsonResponse({ error: "teacher_ids required" }, 400);
  }
  const renterName = String(payload?.renter_name || "").trim() || "다른 선생님";
  const itemNames = Array.isArray(payload?.item_names)
    ? payload.item_names.map((n) => String(n || "").trim()).filter(Boolean)
    : [];
  const itemLabel = itemNames.length <= 2
    ? itemNames.join(", ")
    : `${itemNames.slice(0, 2).join(", ")} 외 ${itemNames.length - 2}종`;
  const body = String(payload?.body || "").trim()
    || `${renterName} 선생님이 정규수업 전에 ${itemLabel || "교구"}을(를) 대여했어요`;
  const result = await deliverPushNotifications(adminClient, vapid, "kiosk_rotation_conflict_rent", {
    teacherIds,
    title: "정규수업 교구 대여 안내",
    body: body.slice(0, 180),
    url: "/gear",
  });
  console.log("[send-push] kiosk_rotation_conflict_rent complete", result);
  return jsonResponse(result);
}

/** 오늘 생일인 활동 선생님을 찾아 슈퍼관리자에게 한 번씩 알립니다. */
async function runTeacherBirthdayReminders(adminClient, vapid) {
  const today = kstYmd(0);
  const monthDay = today.slice(5);
  const superAdminIds = await getSuperAdminIds(adminClient);
  const { data: teachers, error } = await adminClient
    .from("teachers")
    .select("id, name, birth_date")
    .eq("active", true)
    .is("resigned_at", null)
    .not("birth_date", "is", null);
  if (error) throw new Error(error.message);

  const birthdays = (teachers || []).filter((teacher) => String(teacher.birth_date || "").slice(5) === monthDay);
  const { data: sentRows } = birthdays.length
    ? await adminClient
        .from("teacher_birthday_push_log")
        .select("teacher_id")
        .eq("birthday_date", today)
        .in("teacher_id", birthdays.map((teacher) => teacher.id))
    : { data: [] };
  const alreadySent = new Set((sentRows || []).map((row) => row.teacher_id));
  const results = [];

  for (const teacher of birthdays) {
    if (alreadySent.has(teacher.id)) continue;
    const result = await deliverPushNotifications(adminClient, vapid, "teacher_birthday", {
      teacherIds: superAdminIds,
      title: "선생님 생일 알림 🎂",
      body: `오늘은 ${teacher.name || "선생님"}님 생일이에요! 🎂`,
      url: `/my-profile?teacherId=${teacher.id}`,
    });
    await adminClient.from("teacher_birthday_push_log").upsert({
      teacher_id: teacher.id,
      birthday_date: today,
      recipient_count: result.sent || 0,
    }, { onConflict: "teacher_id,birthday_date" });
    results.push({ teacher_id: teacher.id, teacher_name: teacher.name, sent: result.sent || 0 });
  }

  return jsonResponse({ date: today, birthday_count: birthdays.length, results });
}

/** KST 기준 이번 달 YYYY-MM */
function kstYm(addMonths = 0) {
  const ymd = kstYmd(0);
  const [y, m] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + addMonths, 1));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  return `${yy}-${mm}`;
}

function daysInMonth(year: number, month1to12: number) {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

function clampDay(day: number, year: number, month1to12: number) {
  const last = daysInMonth(year, month1to12);
  return Math.min(Math.max(1, Number(day) || 1), last);
}

function ymdInPeriod(periodYm: string, day: number) {
  const [y, m] = String(periodYm).split("-").map(Number);
  const d = clampDay(day, y, m);
  return `${periodYm}-${String(d).padStart(2, "0")}`;
}

function extractBearerToken(authHeader: string | null) {
  if (!authHeader) return "";
  return authHeader.replace(/^Bearer\s+/i, "").trim();
}

function jwtRole(token: string) {
  try {
    const payload = String(token || "").split(".")[1];
    if (!payload) return "";
    const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((payload.length + 3) % 4);
    const parsed = JSON.parse(atob(padded));
    return String(parsed.role || "");
  } catch {
    return "";
  }
}

function isServiceRoleAuth(token: string, ...keys: string[]) {
  const value = String(token || "").trim();
  if (!value) return false;
  if (keys.some((key) => Boolean(key) && value === key)) return true;
  return jwtRole(value) === "service_role";
}

function getPushDisabledTeacherIds() {
  return new Set(
    String(Deno.env.get("PUSH_DISABLED_TEACHER_IDS") || "")
      .split(/[\s,]+/)
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

/** consultation_requested — GAS 등 외부 호출 (인증 불필요, verify_jwt=false 필수) */
function isConsultationRequestedEvent(event: string) {
  return event === "consultation_requested";
}

async function resolveConsultationRequested(adminClient, payload) {
  const name = String(payload?.name || payload?.applicant_name || "").trim() || "고객";
  const program = String(payload?.program || payload?.program_name || "").trim() || "프로그램";
  const brandLabel = consultationBrandLabel(payload?.brand || payload?.source);
  return {
    teacherIds: await getSuperAdminIds(adminClient),
    title: "상담 신청",
    body: `${name}님이 ${program} 상담을 신청했습니다 (${brandLabel})`,
    url: "/",
  };
}

async function runConsultationRequested(adminClient, vapid, payload) {
  const resolved = await resolveConsultationRequested(adminClient, payload || {});
  const result = await deliverPushNotifications(
    adminClient,
    vapid,
    "consultation_requested",
    resolved,
  );
  console.log("[send-push] consultation_requested complete", result);
  return jsonResponse(result);
}

async function getAllActiveTeacherIds(client) {
  const { data } = await client
    .from("teachers")
    .select("id")
    .eq("active", true);
  return (data || []).map((row) => row.id);
}

/** active + role=teacher only (관리자·슈퍼관리자 제외) */
async function getActiveTeacherRoleIds(client) {
  const { data } = await client
    .from("teachers")
    .select("id")
    .eq("active", true)
    .eq("role", "teacher");
  return (data || []).map((row) => row.id);
}

async function getInstitutionTeacherIds(client, institutionId) {
  if (!institutionId) return [];
  const [assignmentsRes, weeklyRes] = await Promise.all([
    client
      .from("institution_teacher_assignments")
      .select("teacher_id")
      .eq("institution_id", institutionId)
      .eq("is_active", true),
    client
      .from("institution_weekly_schedule")
      .select("teacher_id")
      .eq("institution_id", institutionId)
      .not("teacher_id", "is", null),
  ]);
  const ids = new Set<string>();
  for (const row of assignmentsRes.data || []) {
    if (row.teacher_id) ids.add(row.teacher_id);
  }
  for (const row of weeklyRes.data || []) {
    if (row.teacher_id) ids.add(row.teacher_id);
  }
  return [...ids];
}

/** 기관 배정·주간일정 중 role=teacher 인 계정만 */
async function getInstitutionTeacherRoleIds(client, institutionId) {
  if (!institutionId) return [];
  const [assignmentsRes, weeklyRes] = await Promise.all([
    client
      .from("institution_teacher_assignments")
      .select("teacher_id, role")
      .eq("institution_id", institutionId)
      .eq("is_active", true),
    client
      .from("institution_weekly_schedule")
      .select("teacher_id")
      .eq("institution_id", institutionId)
      .not("teacher_id", "is", null),
  ]);
  const ids = new Set<string>();
  for (const row of assignmentsRes.data || []) {
    // 수업 선생님만 (담당 관리자 role=manager 제외). role null은 기존 데이터 → teacher
    if (row.teacher_id && (row.role == null || row.role === "teacher")) {
      ids.add(row.teacher_id);
    }
  }
  for (const row of weeklyRes.data || []) {
    if (row.teacher_id) ids.add(row.teacher_id);
  }
  if (!ids.size) return [];
  const { data } = await client
    .from("teachers")
    .select("id")
    .in("id", [...ids])
    .eq("active", true)
    .eq("role", "teacher");
  return (data || []).map((row) => row.id);
}

async function resolveNoticePostedTeacherIds(client, payload) {
  const explicit = Array.isArray(payload?.teacher_ids)
    ? payload.teacher_ids.filter(Boolean)
    : [];
  if (explicit.length) return explicit;

  const audience = String(payload?.audience_type || "all");
  if (audience === "teachers") {
    return getActiveTeacherRoleIds(client);
  }
  if (audience === "institution_teachers") {
    return getInstitutionTeacherRoleIds(client, payload?.institution_id);
  }
  if (audience === "specific") {
    const ids = Array.isArray(payload?.audience_teacher_ids)
      ? payload.audience_teacher_ids.filter(Boolean)
      : [];
    return ids;
  }
  return getAllActiveTeacherIds(client);
}

async function deliverPushNotifications(
  adminClient,
  vapid: { public: string; private: string; subject: string },
  event: string,
  resolved: { teacherIds: string[]; title: string; body: string; url: string; tag?: string },
) {
  const requestedTeacherIds = [...new Set((resolved.teacherIds || []).filter(Boolean))];
  const disabledTeacherIds = getPushDisabledTeacherIds();
  const suppressedTeacherIds = requestedTeacherIds.filter((id) => disabledTeacherIds.has(id));
  const teacherIds = requestedTeacherIds.filter((id) => !disabledTeacherIds.has(id));
  if (!teacherIds.length) {
    return {
      sent: 0,
      total: 0,
      failed: 0,
      staleRemoved: 0,
      failures: [],
      message: "No recipients",
      suppressedTeacherIds,
    };
  }

  // 알림 모아보기: 푸시 구독이 없거나 놓쳐도 앱 종 아이콘에서 볼 수 있게 저장 (실패해도 발송은 계속)
  try {
    const { error: inboxError } = await adminClient.from("push_inbox").insert(
      teacherIds.map((teacherId) => ({
        teacher_id: teacherId,
        title: String(resolved.title || ""),
        body: String(resolved.body || ""),
        url: String(resolved.url || "/gear"),
        tag: resolved.tag ? String(resolved.tag) : null,
      })),
    );
    if (inboxError) console.warn("[send-push] push_inbox insert failed", inboxError.message);
  } catch (err) {
    console.warn("[send-push] push_inbox insert error", err?.message || err);
  }

  const { data: subscriptions, error: subError } = await adminClient
    .from("push_subscriptions")
    .select("id, teacher_id, endpoint, p256dh, auth, created_at")
    .in("teacher_id", teacherIds);

  if (subError) {
    throw new Error(subError.message);
  }

  if (!subscriptions?.length) {
    return {
      sent: 0,
      total: 0,
      failed: 0,
      staleRemoved: 0,
      failures: [],
      message: "No subscriptions",
      teacherIds,
      suppressedTeacherIds,
    };
  }

  webpush.setVapidDetails(vapid.subject, vapid.public, vapid.private);

  const pushTag = String(resolved.tag || `${event}-${Date.now()}`);
  const pushPayload = JSON.stringify({
    title: resolved.title,
    body: resolved.body,
    url: resolved.url,
    event: pushTag,
    tag: pushTag,
  });

  let sent = 0;
  const staleIds: string[] = [];
  const failures: Array<{ id: string; teacher_id?: string; statusCode?: number; message: string }> = [];

  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      const label = { id: sub.id, teacher_id: sub.teacher_id, endpoint: maskEndpoint(sub.endpoint) };
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          pushPayload,
          { TTL: 60 * 60 * 12, urgency: "high" },
        );
        sent += 1;
        console.log("[send-push] webpush.send OK", label);
      } catch (err) {
        const status = err?.statusCode;
        const message = err?.message || String(err);
        failures.push({
          id: sub.id,
          teacher_id: sub.teacher_id,
          statusCode: status,
          message,
        });
        if (status === 404 || status === 410) {
          staleIds.push(sub.id);
        }
        console.error("[send-push] webpush.send FAILED", { ...label, statusCode: status, message });
      }
    }),
  );

  if (staleIds.length) {
    await adminClient.from("push_subscriptions").delete().in("id", staleIds);
  }

  return {
    sent,
    total: subscriptions.length,
    failed: failures.length,
    staleRemoved: staleIds.length,
    failures,
    teacherIds,
    suppressedTeacherIds,
  };
}

async function runReturnDueReminders(adminClient, vapid) {
  const dueDate = kstTomorrowYmd();
  console.log("[send-push] cron return due reminders", { dueDate });

  const { data: rows, error } = await adminClient
    .from("rental_items")
    .select(`
      id,
      due_date,
      items ( name ),
      rental_requests!inner ( teacher_id )
    `)
    .in("status", ["rented", "partial_returned"])
    .eq("due_date", dueDate);

  if (error) {
    console.error("[send-push] rental_items query failed", error.message);
    return jsonResponse({ error: error.message }, 500);
  }

  const byTeacher = new Map<string, string[]>();
  for (const row of rows || []) {
    const teacherId = row.rental_requests?.teacher_id;
    if (!teacherId) continue;
    const name = row.items?.name || "교구";
    if (!byTeacher.has(teacherId)) byTeacher.set(teacherId, []);
    byTeacher.get(teacherId)!.push(name);
  }

  let totalSent = 0;
  let totalFailed = 0;
  const results: Array<{ teacher_id: string; sent: number; item_names: string[] }> = [];

  for (const [teacherId, itemNames] of byTeacher) {
    const result = await deliverPushNotifications(adminClient, vapid, "return_due_reminder", {
      teacherIds: [teacherId],
      title: "반납 기한 안내",
      body: `내일까지 ${formatItemList(itemNames)} 반납 기한입니다. 잊지 마세요!`,
      url: "/gear",
    });
    totalSent += result.sent;
    totalFailed += result.failed;
    results.push({ teacher_id: teacherId, sent: result.sent, item_names: itemNames });
  }

  const summary = {
    dueDate,
    teachers: byTeacher.size,
    rentalItems: rows?.length ?? 0,
    sent: totalSent,
    failed: totalFailed,
    results,
  };
  console.log("[send-push] cron return due complete", summary);
  return jsonResponse(summary);
}

/** 매일 KST — 일회성 마감일 알림 + 반복 할 일 기간 창 알림 */
async function runTodoDueTodayReminders(adminClient, vapid) {
  const dueDate = kstYmd(0);
  console.log("[send-push] cron todo daily reminders", { dueDate });

  // 1) 일회성: due_date = 오늘, recurrence 아님
  const { data: oneShotRows, error: oneShotErr } = await adminClient
    .from("admin_todos")
    .select("id, content, assignee_id, due_date, is_completed, recurrence_id")
    .eq("is_completed", false)
    .eq("due_date", dueDate)
    .is("recurrence_id", null);

  if (oneShotErr) {
    console.error("[send-push] admin_todos one-shot query failed", oneShotErr.message);
    return jsonResponse({ error: oneShotErr.message }, 500);
  }

  const superIds = await getSuperAdminIds(adminClient);
  const allAdminIds = await getTodoAdminIds(adminClient);

  let totalSent = 0;
  let totalFailed = 0;
  const results: Array<{
    todo_id: string;
    content: string;
    recipients: string[];
    sent: number;
    kind: string;
  }> = [];

  // 받는 사람별로 오늘 할 일을 모아 알림 1건(요약)으로 보낸다.
  const titlesByTeacher = new Map<string, string[]>();
  const addTitle = (teacherId: string, title: string) => {
    if (!teacherId) return;
    const list = titlesByTeacher.get(teacherId) || [];
    if (!list.includes(title)) list.push(title);
    titlesByTeacher.set(teacherId, list);
  };

  for (const todo of oneShotRows || []) {
    const recipients = new Set<string>(superIds);
    if (todo.assignee_id) {
      recipients.add(todo.assignee_id);
    } else {
      for (const id of allAdminIds) recipients.add(id);
    }
    const titleText = String(todo.content || "").trim() || "할 일";
    for (const id of recipients) addTitle(id, titleText);
  }

  // 2) 반복 인스턴스: start_date <= 오늘 <= due_date, 미완료
  const { data: windowRows, error: windowErr } = await adminClient
    .from("admin_todos")
    .select("id, content, assignee_id, start_date, due_date, is_completed, recurrence_id")
    .eq("is_completed", false)
    .not("recurrence_id", "is", null)
    .lte("start_date", dueDate)
    .gte("due_date", dueDate);

  if (windowErr) {
    console.error("[send-push] admin_todos window query failed", windowErr.message);
    return jsonResponse({ error: windowErr.message }, 500);
  }

  for (const todo of windowRows || []) {
    if (!todo.assignee_id) continue;
    addTitle(todo.assignee_id, String(todo.content || "").trim() || "할 일");
  }

  for (const [teacherId, titles] of titlesByTeacher) {
    const shown = titles.slice(0, 3).join(" · ");
    const more = titles.length > 3 ? ` 외 ${titles.length - 3}건` : "";
    const result = await deliverPushNotifications(adminClient, vapid, "todo_due_today", {
      teacherIds: [teacherId],
      title: `오늘 할 일 ${titles.length}건`,
      body: `${shown}${more}`.slice(0, 180),
      url: "/gear?todo=today#todo",
      tag: `todo-due-today-${dueDate}`,
    });
    totalSent += result.sent;
    totalFailed += result.failed;
    results.push({
      todo_id: "",
      content: titles.join(" | "),
      recipients: [teacherId],
      sent: result.sent,
      kind: "daily_digest",
    });
  }

  const summary = {
    dueDate,
    oneShot: (oneShotRows || []).length,
    window: (windowRows || []).length,
    sent: totalSent,
    failed: totalFailed,
    results,
  };
  console.log("[send-push] cron todo daily reminders complete", summary);
  return jsonResponse(summary);
}

/** 활성 반복 템플릿 → 해당 월 admin_todos 인스턴스 생성(멱등) */
async function runTodoRecurrenceSpawn(adminClient, payload: Record<string, unknown> = {}) {
  const periodYm = String(payload.period_ym || kstYm(0)).slice(0, 7);
  const [y, m] = periodYm.split("-").map(Number);
  if (!y || !m) {
    return jsonResponse({ error: "invalid period_ym" }, 400);
  }

  console.log("[send-push] todo_recurrence_spawn", { periodYm });

  const { data: templates, error } = await adminClient
    .from("todo_recurrences")
    .select("*")
    .eq("active", true);

  if (error) {
    console.error("[send-push] todo_recurrences query failed", error.message);
    return jsonResponse({ error: error.message }, 500);
  }

  let created = 0;
  let skipped = 0;
  const details: Array<Record<string, unknown>> = [];

  for (const tmpl of templates || []) {
    const startDate = ymdInPeriod(periodYm, tmpl.start_day);
    const endDate = ymdInPeriod(periodYm, tmpl.end_day);
    if (startDate > endDate) {
      details.push({ id: tmpl.id, error: "invalid day range after clamp" });
      continue;
    }

    let assigneeIds: Array<string | null> = [];
    if (tmpl.audience_type === "assignee") {
      if (tmpl.assignee_id) assigneeIds = [tmpl.assignee_id];
    } else if (tmpl.audience_type === "all_teachers") {
      assigneeIds = await getActiveTeacherRoleIds(adminClient);
    } else if (tmpl.audience_type === "selected_teachers") {
      const raw = Array.isArray(tmpl.teacher_ids) ? tmpl.teacher_ids : [];
      assigneeIds = [...new Set(raw.filter(Boolean).map(String))];
    } else if (tmpl.audience_type === "shared") {
      assigneeIds = [null];
    }

    let tmplCreated = 0;
    let tmplSkipped = 0;
    for (const assigneeId of assigneeIds) {
      let existingQuery = adminClient
        .from("admin_todos")
        .select("id")
        .eq("recurrence_id", tmpl.id)
        .eq("period_ym", periodYm);
      existingQuery = assigneeId == null
        ? existingQuery.is("assignee_id", null)
        : existingQuery.eq("assignee_id", assigneeId);
      const { data: existing } = await existingQuery.maybeSingle();
      if (existing?.id) {
        tmplSkipped += 1;
        skipped += 1;
        continue;
      }
      const row = {
        content: tmpl.content,
        assignee_id: assigneeId,
        start_date: startDate,
        due_date: endDate,
        priority: tmpl.priority || "important",
        checklist: [],
        is_completed: false,
        completed_at: null,
        created_by: tmpl.created_by || null,
        recurrence_id: tmpl.id,
        period_ym: periodYm,
      };
      const { error: insErr } = await adminClient.from("admin_todos").insert(row);
      if (insErr) {
        // race: unique hit
        if (/duplicate|unique/i.test(insErr.message || "")) {
          tmplSkipped += 1;
          skipped += 1;
          continue;
        }
        details.push({ recurrence_id: tmpl.id, assignee_id: assigneeId, error: insErr.message });
        continue;
      }
      tmplCreated += 1;
      created += 1;
    }

    details.push({
      recurrence_id: tmpl.id,
      content: tmpl.content,
      audience_type: tmpl.audience_type,
      assignees: assigneeIds.length,
      created: tmplCreated,
      skipped: tmplSkipped,
      start_date: startDate,
      due_date: endDate,
    });
  }

  const summary = { periodYm, templates: (templates || []).length, created, skipped, details };
  console.log("[send-push] todo_recurrence_spawn complete", summary);
  return jsonResponse(summary);
}

async function isScheduleSuperAdmin(client, userId) {
  const { data } = await client
    .from("teachers")
    .select("role")
    .eq("id", userId)
    .maybeSingle();
  return data?.role === "superadmin";
}

async function resolveNotification(event, payload, userId, adminClient) {
  switch (event) {
    case "rental_approved": {
      if (!(await isItemAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      return {
        teacherIds: [payload.teacher_id],
        title: "대여 승인",
        body: `${formatItemList(payload.item_names)} 교구 대여가 승인됐습니다`,
        url: "/gear",
      };
    }
    case "rental_rejected": {
      if (!(await isItemAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const reason = String(payload.reason || "").trim() || "없음";
      return {
        teacherIds: [payload.teacher_id],
        title: "대여 거절",
        body: `${formatItemList(payload.item_names)} 교구 대여가 거절됐습니다 (사유: ${reason})`,
        url: "/gear",
      };
    }
    case "rental_requested": {
      if (userId !== payload.teacher_id) {
        return { error: "Forbidden", status: 403 };
      }
      return {
        teacherIds: await getItemAdminIds(adminClient),
        title: "대여 신청",
        body: `${payload.teacher_name} 선생님이 ${formatItemList(payload.item_names)} 교구 대여를 신청했습니다`,
        url: "/gear",
      };
    }
    case "return_submitted": {
      if (userId !== payload.teacher_id) {
        return { error: "Forbidden", status: 403 };
      }
      return {
        teacherIds: await getItemAdminIds(adminClient),
        title: "반납 신청",
        body: `${payload.teacher_name} 선생님이 ${formatItemList(payload.item_names)} 교구를 반납했습니다`,
        url: "/gear",
      };
    }
    case "return_rejected": {
      if (!(await isItemAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const reason = String(payload.reason || "").trim() || "없음";
      return {
        teacherIds: [payload.teacher_id],
        title: "반납 거절",
        body: `${formatItemList(payload.item_names)} 교구 반납이 거절됐습니다 (사유: ${reason}). 대여중 상태로 유지됩니다.`,
        url: "/gear",
      };
    }
    case "gear_registered": {
      if (!(await isItemAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const itemName = String(payload.item_name || "").trim().slice(0, 100);
      const actorName = String(payload.actor_name || "").trim().slice(0, 50) || "관리자";
      if (!itemName) {
        return { error: "item_name required", status: 400 };
      }
      return {
        teacherIds: await getTodoAdminIds(adminClient),
        title: "새 교구 등록",
        body: `${actorName}님이 ${itemName}을(를) 재고에 추가했습니다`,
        url: "/gear",
      };
    }
    case "rental_extended": {
      if (userId !== payload.teacher_id) {
        return { error: "Forbidden", status: 403 };
      }
      const weeks = Number(payload.weeks) || 0;
      const weekLabel = weeks ? ` ${weeks}주` : "";
      return {
        teacherIds: await getItemAdminIds(adminClient),
        title: "대여 연장 신청",
        body: `${payload.teacher_name} 선생님이 ${formatItemList(payload.item_names)} 교구 대여를${weekLabel} 연장 신청했습니다`,
        url: "/gear",
      };
    }
    case "rental_rotation_due_notice": {
      if (!(await isItemAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const itemName = String(payload.item_name || "").trim() || "교구";
      const returnByYmd = String(payload.return_by || payload.week_start || "").slice(0, 10);
      if (returnByYmd && returnByYmd < kstYmd(0)) {
        console.warn("[send-push] skip rental_rotation_due_notice: return_by is in the past", {
          return_by: returnByYmd,
          week_start: payload.week_start,
        });
        return { teacherIds: [], title: "", body: "", url: "/gear" };
      }
      const returnBy = formatKoMonthDay(returnByYmd);
      const nextTeacher = String(payload.next_teacher_name || "").trim();
      const nextPart = nextTeacher
        ? ` (다음: ${nextTeacher} 선생님 정규수업/순환)`
        : " (다음 정규수업/순환 예약 있음)";
      return {
        teacherIds: [payload.teacher_id],
        title: "반납 기한 안내",
        body: `${itemName}은(는) ${returnBy}까지 반드시 반납해 주세요${nextPart}`,
        url: "/gear",
      };
    }
    case "schedule_change": {
      if (userId !== payload.teacher_id) {
        return { error: "Forbidden", status: 403 };
      }
      const dateLabel = formatClassDate(payload.class_date);
      const inst = payload.institution_name || "원 미지정";
      const adminIds = await getScheduleAdminIds(adminClient);
      const teacherIds = [...new Set([payload.teacher_id, ...adminIds])];
      return {
        teacherIds,
        title: "수업 변동",
        body: `수업 변동 알림: ${inst} ${dateLabel} 수업이 변경됐습니다`,
        url: "/schedule",
      };
    }
    case "extra_lesson_registered": {
      const isSelf = userId === payload.teacher_id;
      const isAdmin = await isScheduleAdmin(adminClient, userId);
      if (!isSelf && !isAdmin) {
        return { error: "Forbidden", status: 403 };
      }
      const name = String(payload.teacher_name || "").trim() || "선생님";
      const dateLabel = formatClassDate(payload.class_date);
      const typeLabel = String(payload.class_type || "수업").trim() || "수업";
      const amountNum = Number(payload.amount) || 0;
      const amountLabel = amountNum > 0
        ? `${amountNum.toLocaleString("ko-KR")}원`
        : "금액 미정";
      const body = String(payload.body || "").trim()
        || `${name}님이 추가수업/수당을 등록했어요: ${dateLabel} ${typeLabel} ${amountLabel}`;
      return {
        teacherIds: await getSuperAdminIds(adminClient),
        title: "추가수업/수당 등록",
        body,
        url: "/schedule",
      };
    }
    case "notice_posted": {
      if (!(await isScheduleAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const title = String(payload.title || "").trim() || "제목 없음";
      const noticeId = payload.notice_id || payload.id;
      const noticeUrl = noticeId
        ? `/gear?page=notices&notice=${encodeURIComponent(String(noticeId))}`
        : "/gear?page=notices";
      return {
        teacherIds: await resolveNoticePostedTeacherIds(adminClient, payload || {}),
        title: "공지사항",
        body: `새 공지사항: ${title}`,
        url: noticeUrl,
      };
    }
    case "event_scheduled": {
      if (!(await isScheduleAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const eventName = String(payload.note || payload.event_name || "행사").trim();
      const dateLabel = formatClassDate(payload.event_date || payload.exception_date);
      const teacherIds = await getInstitutionTeacherIds(adminClient, payload.institution_id);
      return {
        teacherIds,
        title: "행사 일정",
        body: `새 행사 일정: ${eventName}${dateLabel ? ` ${dateLabel}` : ""}`,
        url: "/schedule",
      };
    }
    case "substitute_lesson": {
      if (!(await isScheduleSuperAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const body = String(payload.body || "").trim();
      if (!body || !payload.teacher_id) {
        return { error: "teacher_id and body required", status: 400 };
      }
      return {
        teacherIds: [payload.teacher_id],
        title: "대체수업",
        body,
        url: "/schedule",
      };
    }
    case "class_reassigned": {
      if (!(await isScheduleAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      if (!payload.teacher_id) {
        return { error: "teacher_id required", status: 400 };
      }
      return {
        teacherIds: [payload.teacher_id],
        title: "수업 배정",
        body: String(payload.body || "수업이 배정됐습니다"),
        url: "/schedule",
      };
    }
    case "class_incident_reported": {
      if (payload.teacher_id && userId !== payload.teacher_id) {
        const adminCaller = await isScheduleAdmin(adminClient, userId);
        if (!adminCaller) {
          return { error: "Forbidden", status: 403 };
        }
      }
      const isSafety = String(payload.incident_category || "") === "safety";
      const name = String(payload.teacher_name || "").trim() || "선생님";
      const inst = String(payload.institution_name || "").trim() || "원 미지정";
      const dateLabel = formatClassDate(payload.class_date);
      const detail = String(payload.body || "").trim();
      const body = isSafety
        ? `${name}님이 안전사고를 보고했습니다. ${inst}${dateLabel ? ` ${dateLabel}` : ""} — 바로 확인해 주세요${detail ? `: ${detail}` : ""}`
        : `${name}님이 수업 특이사항을 남겼습니다. ${inst}${dateLabel ? ` ${dateLabel}` : ""}${detail ? `: ${detail}` : ""}`;
      return {
        teacherIds: await getScheduleAdminIds(adminClient),
        title: isSafety ? "안전사고 보고" : "수업 특이사항",
        body,
        url: "/schedule?view=class-incidents",
      };
    }
    case "class_unassigned_admin": {
      if (!(await isScheduleAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const adminIds = await getScheduleAdminIds(adminClient);
      return {
        teacherIds: adminIds,
        title: "수업 미배정",
        body: String(payload.body || "퇴직 후 미배정 수업이 있습니다"),
        url: "/schedule",
      };
    }
    case "institution_teacher_assigned": {
      if (!(await isScheduleAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      if (!payload.teacher_id) {
        return { error: "teacher_id required", status: 400 };
      }
      return {
        teacherIds: [payload.teacher_id],
        title: "원 담당 배정",
        body: String(payload.body || "원 담당이 배정됐습니다"),
        url: "/schedule",
      };
    }
    case "institution_teacher_changed": {
      if (!(await isScheduleAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      if (!payload.teacher_id) {
        return { error: "teacher_id required", status: 400 };
      }
      return {
        teacherIds: [payload.teacher_id],
        title: "원 담당 변경",
        body: String(payload.body || "원 담당이 변경됐습니다"),
        url: "/schedule",
      };
    }
    case "task_assigned": {
      if (!(await canManageTodos(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const title = String(payload.title || "").trim() || "새 업무";
      const pri = String(payload.priority || "").trim();
      const priLabel = pri === "urgent" ? "긴급" : pri === "important" ? "중요" : pri === "normal" ? "일반" : "";
      let teacherIds = payload.assignee_id
        ? [String(payload.assignee_id)]
        : await getTodoAdminIds(adminClient);
      teacherIds = teacherIds.filter((id) => id && id !== userId);
      return {
        teacherIds,
        title: "새 할 일",
        body: priLabel
          ? `[${priLabel}] ${title}`
          : `새 할 일이 등록됐습니다: ${title}`,
        url: "/gear?page=notices",
      };
    }
    case "task_item_completed": {
      if (!(await canManageTodos(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      const actor = String(payload.actor_name || "").trim() || "담당자";
      const item = String(payload.item_text || "").trim() || "항목";
      let teacherIds = await getTodoAdminIds(adminClient);
      teacherIds = teacherIds.filter((id) => id && id !== userId);
      return {
        teacherIds,
        title: "할 일 진행",
        body: `${actor}님이 "${item}"을(를) 완료했습니다`,
        url: "/gear?page=notices",
      };
    }
    case "consultation_requested": {
      return resolveConsultationRequested(adminClient, payload);
    }
    case "class_checkin_test": {
      if (!(await isScheduleSuperAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      return {
        teacherIds: [userId],
        title: "[테스트] 오늘 수업 마치셨나요?",
        body: "[테스트] 오늘 미확인 수업 2건 · 완료/수정 후 특이사항을 남겨 주세요",
        url: "/schedule?view=class-checkin&demo=1",
      };
    }
    case "class_incident_test": {
      if (!(await isScheduleSuperAdmin(adminClient, userId))) {
        return { error: "Forbidden", status: 403 };
      }
      return {
        teacherIds: await getSuperAdminIds(adminClient),
        title: "[테스트] 안전사고 보고",
        body: "[테스트] 아이 다침 · 바로 확인해 주세요. 운영 배포 전 특이사항 카테고리·강조 표시 확인용입니다",
        url: "/schedule?view=class-incidents",
      };
    }
    default:
      return { error: "Unknown event", status: 400 };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  console.log("[send-push] request received", { method: req.method });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const customServiceKey = (Deno.env.get("SERVICE_ROLE_KEY") ?? "").trim();
    const autoServiceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
    const serviceKey = autoServiceKey || customServiceKey;
    const vapidPublic = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
    const vapidPrivate = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
    const vapidSubject = Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@gts.kr";
    const vapid = { public: vapidPublic, private: vapidPrivate, subject: vapidSubject };

    if (!vapidPublic || !vapidPrivate) {
      return jsonResponse({ error: "VAPID keys not configured" }, 500);
    }

    const adminClient = createClient(supabaseUrl, serviceKey);

    let body: { event?: string; payload?: Record<string, unknown> };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const { event, payload } = body;
    if (!event) {
      return jsonResponse({ error: "event is required" }, 400);
    }

    // ── 상담 신청: 인증 없이 허용 (Google Apps Script) ──
    if (isConsultationRequestedEvent(event)) {
      console.log("[send-push] consultation_requested (public)", { payload });
      return await runConsultationRequested(adminClient, vapid, payload);
    }

    const authHeader = req.headers.get("Authorization");
    const bearerToken = extractBearerToken(authHeader);
    const apiKeyHeader = req.headers.get("apikey")?.trim() ?? "";
    const isServiceRole = isServiceRoleAuth(bearerToken, customServiceKey, autoServiceKey)
      || isServiceRoleAuth(apiKeyHeader, customServiceKey, autoServiceKey);

    console.log("[send-push] auth", {
      event,
      isServiceRole,
      hasAuthHeader: Boolean(authHeader),
      hasApiKeyHeader: Boolean(apiKeyHeader),
    });

    // ── pg_cron: service role만 ──
    if (isServiceRole && SERVICE_ROLE_EVENTS.has(event)) {
      if (event === "cron_gear_rental_reminder") {
        return await runGearRentalReminder(adminClient, vapid, payload || {});
      }
      if (event === "cron_teacher_birthday_reminders") {
        return await runTeacherBirthdayReminders(adminClient, vapid);
      }
      if (event === "cron_return_due_reminders") {
        return await runReturnDueReminders(adminClient, vapid);
      }
      if (event === "cron_overdue_return_reminders") {
        return await runOverdueReturnReminders(adminClient, vapid);
      }
      if (event === "todo_due_today") {
        return await runTodoDueTodayReminders(adminClient, vapid);
      }
      if (event === "todo_recurrence_spawn") {
        return await runTodoRecurrenceSpawn(adminClient, payload || {});
      }
      if (event === "giti_report_ready") {
        return await runGitiReportReady(adminClient, vapid, payload || {});
      }
      if (event === "kiosk_rotation_conflict_rent") {
        return await runKioskRotationConflictRent(adminClient, vapid, payload || {});
      }
      if (event === "cron_class_checkin") {
        const result = await runClassCheckinReminders(adminClient, vapid, deliverPushNotifications);
        console.log("[send-push] cron_class_checkin complete", result);
        return jsonResponse(result);
      }
      if (event === "class_checkin_test") {
        const teacherIds = await getSuperAdminIds(adminClient);
        const result = await deliverPushNotifications(adminClient, vapid, "class_checkin_test", {
          teacherIds,
          title: "[테스트] 오늘 수업 마치셨나요?",
          body: "[테스트] 오늘 미확인 수업 2건 · 완료/수정 후 특이사항을 남겨 주세요",
          url: "/schedule?view=class-checkin&demo=1",
        });
        console.log("[send-push] class_checkin_test (service) complete", result);
        return jsonResponse(result);
      }
      if (event === "class_incident_test") {
        const teacherIds = await getSuperAdminIds(adminClient);
        const result = await deliverPushNotifications(adminClient, vapid, "class_incident_test", {
          teacherIds,
          title: "[테스트] 안전사고 보고",
          body: "[테스트] 아이 다침 · 바로 확인해 주세요. 운영 배포 전 특이사항 카테고리·강조 표시 확인용입니다",
          url: "/schedule?view=class-incidents",
        });
        console.log("[send-push] class_incident_test (service) complete", result);
        return jsonResponse(result);
      }
      if (event === "class_incident_reported") {
        const resolved = await resolveNotification("class_incident_reported", payload || {}, "", adminClient);
        if (resolved.error) {
          return jsonResponse({ error: resolved.error }, resolved.status || 400);
        }
        const teacherIds = payload?.notify_all_admins
          ? resolved.teacherIds
          : await getSuperAdminIds(adminClient);
        const result = await deliverPushNotifications(adminClient, vapid, "class_incident_reported", {
          ...resolved,
          teacherIds,
        });
        console.log("[send-push] class_incident_reported (service) complete", result);
        return jsonResponse(result);
      }
    }

    if (isServiceRole) {
      return jsonResponse({ error: "Forbidden service event", event }, 403);
    }

    // ── 로그인 사용자 JWT (앱 내 sendPushEvent) ──
    if (!authHeader) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const userClient = createClient(
      supabaseUrl,
      Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) {
      console.error("[send-push] getUser failed", userError?.message);
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    // 슈퍼관리자: 이번 달 인스턴스 즉시 생성
    if (event === "todo_recurrence_spawn") {
      if (!(await isScheduleSuperAdmin(adminClient, user.id))) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
      return await runTodoRecurrenceSpawn(adminClient, payload || {});
    }

    console.log("[send-push] invoke", { event, callerUserId: user.id, payload });

    const resolved = await resolveNotification(event, payload || {}, user.id, adminClient);
    if (resolved.error) {
      return jsonResponse({ error: resolved.error }, resolved.status || 400);
    }

    const result = await deliverPushNotifications(adminClient, vapid, event, resolved);
    console.log("[send-push] complete", result);
    return jsonResponse(result);
  } catch (err) {
    console.error("[send-push] unhandled error", err?.message || err, err);
    return jsonResponse({ error: err?.message || "Internal error" }, 500);
  }
});
