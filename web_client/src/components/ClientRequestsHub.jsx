import { lazy, Suspense, useEffect, useState } from "react";
import { api } from "../api.js";
import { ApiBaseContext, WORKSPACE_API } from "../apiBase.js";
import { date, errorText } from "../domain.js";
import { usePermission } from "../hooks/usePermission.jsx";
import { NewTypeDialog } from "./AiNewType.jsx";
import ClientRequests from "./ClientRequests.jsx";
import RequestTypeMenu from "./RequestTypeMenu.jsx";
import {
  CardGridSkeleton,
  EmptyState,
  PageHeader,
  PageTabs,
  TableSkeleton,
} from "./design.jsx";
import { Badge, ResourceState, useResource } from "./ui.jsx";

const WorkflowDiagrams = lazy(() => import("./WorkflowDiagrams.jsx"));
const RequestWorkflowsPage = lazy(() => import("./RequestWorkflowsPage.jsx"));
const AiProcessGuide = lazy(() => import("./AiProcessGuide.jsx"));

const STAGES = [
  ["YEU_CAU", "1. Yêu cầu"],
  ["PHE_DUYET", "2. Phê duyệt"],
  ["THUC_HIEN", "3. Thực hiện"],
  ["NGHIEM_THU", "4. Nghiệm thu"],
  ["HOAN_THANH", "5. Hoàn thành"],
];
const STAGE_SUMMARY_KEYS = {
  YEU_CAU: "stage_1_yeu_cau",
  PHE_DUYET: "stage_2_phe_duyet",
  THUC_HIEN: "stage_3_thuc_hien",
  NGHIEM_THU: "stage_4_nghiem_thu",
  HOAN_THANH: "stage_5_hoan_thanh",
};
const QUEUE_ROLES = {
  APPROVER: "approval",
  EXECUTOR: "execution",
  ACCEPTOR: "acceptance",
};

/** Grouped request catalog powered by RequestTypeMenu; picking a type opens Step 2 directly. */
function CatalogTab({ onNew }) {
  const { canCreate } = usePermission("requests_workflows");
  const [menu, setMenu] = useState([]);
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [circuitBreaker, setCircuitBreaker] = useState(null);
  const [newTypeText, setNewTypeText] = useState("");
  const [catalogVersion, setCatalogVersion] = useState(0);

  useEffect(() => {
    let active = true;
    api("/api/v1/meta/request-type-forms")
      .then((result) => {
        if (!active) return;
        const items = result.items || [];
        const names = Object.fromEntries(items.map((item) => [item.code, item.name]));
        const choices =
          result.approval_menu?.map((item) => ({ ...item, name: names[item.code] })) ||
          items.map((item) => ({
            group: "Biểu mẫu đang hoạt động",
            label: item.name || item.code,
            code: item.code,
            lifecycle: item.lifecycle,
            description: "Quy trình được công bố",
            available: true,
          }));
        setMenu(choices);
        setGroups(result.groups || []);
        setError("");
      })
      .catch((err) => {
        if (active) setError(errorText(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [catalogVersion]);

  useEffect(() => {
    let active = true;
    const fetchCb = () => {
      fetch("/api/v1/system/api-circuit-breaker-status")
        .then((r) => r.json())
        .then((data) => {
          if (active) setCircuitBreaker(data);
        })
        .catch(() => {});
    };
    fetchCb();
    const interval = setInterval(fetchCb, 8000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const enrichedMenu = menu.map((m) => {
    const isBlocked = Boolean(circuitBreaker?.disabled_request_types?.includes(m.code));
    return {
      ...m,
      isBlocked,
      blockedNotice: isBlocked ? circuitBreaker?.disabled_type_notices?.[m.code] : null,
    };
  });

  function openTemplate(choice) {
    onNew({
      start: {
        type: choice.code,
        label: choice.label,
        preset: choice.preset,
      },
    });
  }

  return (
    <section className="panel">
      {loading && (
        <output className="ds-loading" aria-live="polite" aria-busy="true">
          <span className="sr-only">Đang tải danh mục biểu mẫu và quyền tạo đơn…</span>
          <CardGridSkeleton count={6} />
        </output>
      )}
      {error && (
        <p role="alert" className="error">
          Không tải được danh mục: {error}
        </p>
      )}
      {!loading && !error && (
        <RequestTypeMenu
          options={enrichedMenu}
          groups={groups}
          disabled={!canCreate}
          onSelect={openTemplate}
          onStartType={
            canCreate
              ? (suggestion, title) => {
                  const item = enrichedMenu.find(
                    (entry) => entry.code === suggestion.code && entry.available,
                  );
                  onNew({
                    start: {
                      type: suggestion.code,
                      label: item?.label || suggestion.name,
                      preset: item?.preset,
                      title,
                    },
                  });
                }
              : undefined
          }
          onNewType={canCreate ? setNewTypeText : undefined}
        />
      )}
      {newTypeText && (
        <NewTypeDialog
          text={newTypeText}
          onClose={() => setNewTypeText("")}
          onStart={({ type: code, label, title }) => {
            setNewTypeText("");
            setCatalogVersion((value) => value + 1);
            onNew({ start: { type: code, label, title } });
          }}
        />
      )}
    </section>
  );
}

/** Every request the user takes part in, filtered by the 5 business stages. */
function StageBoardTab({ onOpen, revision }) {
  const board = useResource(`${WORKSPACE_API}/my-requests?r=${revision}`);
  const [stage, setStage] = useState("ALL");
  const [search, setSearch] = useState("");
  const summary = board.data?.summary || {};
  const needle = search.trim().toLocaleLowerCase("vi-VN");
  const rows = (board.data?.items || []).filter(
    (r) =>
      (stage === "ALL" || r.current_stage === stage) &&
      (!needle ||
        `${r.request_code || ""} ${r.title || ""} ${r.request_type || ""} ${r.user_role_in_request || ""}`
          .toLocaleLowerCase("vi-VN")
          .includes(needle)),
  );

  return (
    <ResourceState resource={board} skeleton={<TableSkeleton rows={5} cols={7} />}>
      <div className="stage-filter-row" role="group" aria-label="Lọc theo giai đoạn">
        <button
          type="button"
          aria-pressed={stage === "ALL"}
          className={stage === "ALL" ? "stage-chip is-active" : "stage-chip"}
          onClick={() => setStage("ALL")}
        >
          Tất cả <strong>{summary.total_requests ?? 0}</strong>
        </button>
        {STAGES.map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={stage === key}
            className={stage === key ? "stage-chip is-active" : "stage-chip"}
            onClick={() => setStage(key)}
          >
            {label} <strong>{summary[STAGE_SUMMARY_KEYS[key]] ?? 0}</strong>
          </button>
        ))}
      </div>

      <div className="panel" style={{ marginBottom: 16 }}>
        <label style={{ display: "grid", gap: 6, maxWidth: 420, fontSize: 13, fontWeight: 600 }}>
          Lọc nhanh theo mã hoặc tiêu đề hồ sơ
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Nhập mã REQ hoặc tiêu đề…"
          />
        </label>
      </div>

      {rows.length === 0 ? (
        <section className="panel">
          <EmptyState
            title="Chưa có hồ sơ ở giai đoạn này"
            description="Các hồ sơ bạn tạo, phê duyệt, thực hiện hoặc nghiệm thu sẽ hiển thị đầy đủ tại đây."
          />
        </section>
      ) : (
        <section className="panel table-panel">
          <div className="table-wrap">
            <table className="responsive-records">
              <thead>
                <tr>
                  <th>Mã hồ sơ</th>
                  <th>Tiêu đề yêu cầu</th>
                  <th>Nghiệp vụ</th>
                  <th>Giai đoạn</th>
                  <th>Trạng thái</th>
                  <th>Vai trò của bạn</th>
                  <th>Ngày tạo</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.request_id}>
                    <td data-label="Mã hồ sơ">
                      <button
                        type="button"
                        className="link"
                        onClick={() => onOpen(r.request_id)}
                      >
                        <strong>{r.request_code}</strong>
                      </button>
                    </td>
                    <td data-label="Tiêu đề yêu cầu">
                      <strong>{r.title || r.request_type}</strong>
                    </td>
                    <td data-label="Nghiệp vụ">
                      {r.request_type}{" "}
                      <small className="muted">(Loại {r.category_code})</small>
                    </td>
                    <td data-label="Giai đoạn">{r.current_stage_label}</td>
                    <td data-label="Trạng thái">
                      <Badge value={r.final_status} />
                    </td>
                    <td data-label="Vai trò của bạn">{r.user_role_in_request}</td>
                    <td data-label="Ngày tạo">{date(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </ResourceState>
  );
}

export default function ClientRequestsHub({
  user,
  onOpen,
  onNew,
  revision,
  initialTab = "catalog",
}) {
  const perms = usePermission("requests_workflows");
  const canConfigure = perms.canUpdate || perms.canDelete;
  const queue = Object.entries(QUEUE_ROLES).find(([role]) =>
    user.roles.includes(role),
  )?.[1];
  const tabs = [
    ["catalog", "Tạo yêu cầu mới"],
    ["board", "Theo dõi 5 giai đoạn"],
    ...(user.roles.includes("REQUESTER") ? [["mine", "Yêu cầu của tôi"]] : []),
    ...(queue ? [["assigned", "Việc được giao"]] : []),
    ...(canConfigure ? [["config", "Cấu hình mẫu yêu cầu"]] : []),
    ["diagrams", "Sơ đồ luồng"],
    ["ai", "Quy trình AI"],
  ];
  const [tab, setTab] = useState(() =>
    tabs.some(([key]) => key === initialTab) ? initialTab : "catalog",
  );
  return (
    <>
      <PageHeader
        eyebrow="LUỒNG CÔNG VIỆC"
        title="Yêu cầu & Quy trình"
        description="Khởi tạo đề xuất mới theo danh mục chuẩn, theo dõi tiến trình và xử lý công việc xuyên suốt 5 giai đoạn nghiệp vụ."
      />
      <PageTabs
        label="Yêu cầu & Quy trình"
        value={tab}
        onChange={setTab}
        tabs={tabs}
      />
      <div style={{ marginTop: 16 }}>
        {tab === "catalog" && <CatalogTab onNew={onNew} />}
        {tab === "board" && <StageBoardTab onOpen={onOpen} revision={revision} />}
        {tab === "mine" && (
          <ClientRequests
            key="mine"
            initialStage="mine"
            user={user}
            revision={revision}
            onOpen={onOpen}
            onNew={() => onNew({})}
          />
        )}
        {tab === "assigned" && (
          <ClientRequests
            key="assigned"
            initialStage={queue}
            user={user}
            revision={revision}
            onOpen={onOpen}
            onNew={() => onNew({})}
          />
        )}
        <Suspense fallback={<CardGridSkeleton count={4} />}>
          {tab === "config" && (
            <ApiBaseContext.Provider value={WORKSPACE_API}>
              <RequestWorkflowsPage />
            </ApiBaseContext.Provider>
          )}
          {tab === "ai" && (
            <AiProcessGuide user={user} onOpen={onOpen} portal="client" />
          )}
          {tab === "diagrams" && <WorkflowDiagrams />}
        </Suspense>
      </div>
    </>
  );
}
