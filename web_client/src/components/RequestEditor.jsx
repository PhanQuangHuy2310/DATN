import { Fragment, useEffect, useRef, useState } from "react";
import { api, idempotencyKey, notify } from "../api.js";
import {
  fields,
  fieldLabels,
  resolveFieldLabel,
  types,
  errorText,
  riskLevels,
  approvalLevels,
  typeLevels,
  enumLabels,
} from "../domain.js";
import {
  formatThousandDots,
  isCurrencyField,
  parseDigits,
  typedDigits,
  vndToVietnameseWords,
} from "../formatters.js";
import { Badge, command } from "./ui.jsx";
import { AiAutoInsight, riskPayload } from "./AiAssist.jsx";
import { NewTypeDialog } from "./AiNewType.jsx";
import RequestTypeMenu from "./RequestTypeMenu.jsx";
import RoutePreview from "./RoutePreview.jsx";
import { carriedValues, decideTypeSwitch, intentText, isNewNeed, offerNewType } from "../aiTypeSwitch.js";
import { CardGridSkeleton, ConfirmDialog } from "./design.jsx";

// String properties representing evidence are stored as sanitized filenames in
// the published schema, while the actual file bytes go through Attachment API.
const isEvidenceField = (name) =>
  /(?:_file|_files|_pdf|_doc|_images|photo_evidence|board_resolution|handover_doc)$/.test(
    name,
  );

// L7: form_schema is stored as jsonb, which re-sorts object keys (shortest
// first), so "end_time" came before "start_time". Render in business order:
// title, subject, dates/times (start before end), amounts, free text last.
// Unknown fields keep their relative order (Array.prototype.sort is stable).
const FIELD_ORDER = [
  "title", "leave_kind", "change_type", "special_leave_type",
  "room_code", "room_name", "vehicle_code", "asset_category", "asset_code", "app_code",
  "requested_role", "destination", "transportation", "target_department",
  "booking_date", "date", "work_date", "start_date", "start_time", "end_date", "end_time",
  "effective_date", "due_date", "duration_days", "hours",
  "quantity", "attendees_count", "passengers", "amount", "amount_vnd",
];
const TRAILING_FIELDS = ["purpose", "reason", "description", "task_list", "notes"];
function fieldRank(name) {
  const at = FIELD_ORDER.indexOf(name);
  if (at >= 0) return at;
  const tail = TRAILING_FIELDS.indexOf(name);
  return tail >= 0 ? 1000 + tail : 500;
}
export function orderFormFields(entries) {
  return [...entries].sort(([a], [b]) => fieldRank(a) - fieldRank(b));
}

function CurrencyInput({ name, initialValue, isRequired, min, max }) {
  const [digits, setDigits] = useState(() => typedDigits(parseDigits(initialValue)).slice(0, 15));
  const [text, setText] = useState(() => formatThousandDots(parseDigits(initialValue)));
  const [focused, setFocused] = useState(false);
  const formatted = formatThousandDots(digits);
  const words = vndToVietnameseWords(digits);

  function syncInput(target, raw) {
    // Giữ nguyên chuỗi người dùng đang gõ khi focus (không chèn dấu chấm hay dời
    // vị trí con trỏ giữa lúc bộ gõ tiếng Việt IME đang composition gây lặp ký tự).
    setText(raw);
    const nextDigits = typedDigits(raw).slice(0, 15);
    setDigits(nextDigits);
    if (isRequired && raw.trim() && !nextDigits) {
      target.setCustomValidity("Vui lòng nhập số tiền hợp lệ bằng chữ số.");
    } else {
      target.setCustomValidity("");
    }
  }

  function handleFocus() {
    setFocused(true);
    setText(digits);
  }

  function handleBlur(e) {
    const nextDigits = typedDigits(e.currentTarget.value).slice(0, 15);
    setFocused(false);
    setDigits(nextDigits);
    setText(formatThousandDots(nextDigits));
    e.currentTarget.setCustomValidity("");
  }

  return (
    <div className="ds-currency-field">
      <div className="ds-currency-input-wrap">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          required={isRequired}
          value={focused ? text : formatted}
          onFocus={handleFocus}
          onChange={(e) => syncInput(e.currentTarget, e.currentTarget.value)}
          onCompositionEnd={(e) => syncInput(e.currentTarget, e.currentTarget.value)}
          onBlur={handleBlur}
          placeholder="Nhập số tiền (ví dụ: 1500000)"
          aria-describedby={words ? `words-${name}` : undefined}
        />
        <span className="ds-currency-suffix" aria-hidden="true">
          VND
        </span>
      </div>
      <input type="hidden" name={name} value={digits} />
      {words ? (
        <small id={`words-${name}`} className="ds-currency-helper">
          {focused ? (
            <>
              Số tiền: <strong>{formatted} ₫</strong> · Bằng chữ: <strong>{words}</strong>
            </>
          ) : (
            <>
              Bằng chữ: <strong>{words}</strong>
            </>
          )}
        </small>
      ) : (
        (min != null || max != null) && (
          <small className="muted">
            {min != null ? `Tối thiểu ${Number(min).toLocaleString("vi-VN")} ₫` : ""}
            {min != null && max != null ? " · " : ""}
            {max != null ? `Tối đa ${Number(max).toLocaleString("vi-VN")} ₫` : ""}
          </small>
        )
      )}
    </div>
  );
}

function FormFieldControl({
  name,
  kind,
  spec,
  isRequired,
  initialValue,
  evidenceName,
  colleagues,
  fieldOptions,
  locked,
  selectedAppCode,
  onAppCodeChange,
}) {
  if (kind === "evidence") {
    const attached = evidenceName || initialValue;
    return (
      <>
        <input
          name={`evidence_${name}`}
          type="file"
          accept="application/pdf,image/jpeg,image/png"
          required={isRequired && !attached}
        />
        {attached && <small className="ds-attached-hint">Đã gắn tệp: {attached}</small>}
        <small className="muted">
          Định dạng PDF/JPG/PNG, tối đa 10 MB.{" "}
          {isRequired ? "Bắt buộc đính kèm khi gửi." : "Tùy chọn."}
        </small>
      </>
    );
  }
  if (spec?.format === "uuid" && name.endsWith("user_id")) {
    return (
      <select name={name} defaultValue={initialValue ?? ""} required={isRequired}>
        <option value="">— Chọn đồng nghiệp trong phòng ban —</option>
        {colleagues.map((person) => (
          <option key={person.id} value={person.id}>
            {person.display_name}
          </option>
        ))}
      </select>
    );
  }
  if (locked) {
    const rawVal = initialValue ?? "";
    const displayVal = enumLabels[rawVal] || rawVal;
    return (
      <div className="ds-preset-field">
        <input type="hidden" name={name} value={rawVal} />
        <input
          type="text"
          value={displayVal}
          readOnly
          aria-readonly="true"
          className="is-preset"
        />
        <small className="muted">Được thiết lập sẵn theo biểu mẫu đã chọn</small>
      </div>
    );
  }
  const external = fieldOptions?.[name];
  if (external) {
    const filteredOptions =
      name === "requested_role" && selectedAppCode
        ? external.filter((opt) => !opt.app_code || opt.app_code === selectedAppCode)
        : external;
    return (
      <select
        name={name}
        defaultValue={initialValue ?? ""}
        required={isRequired}
        onChange={
          name === "app_code" && onAppCodeChange
            ? (e) => onAppCodeChange(e.target.value)
            : undefined
        }
      >
        <option value="">— Chọn trong danh mục hệ thống —</option>
        {filteredOptions.map((option) => (
          <option key={option.value} value={option.value} disabled={!option.available}>
            {option.label}
            {option.available ? "" : " (tạm ngưng phục vụ)"}
          </option>
        ))}
      </select>
    );
  }
  if (Array.isArray(spec?.enum)) {
    return (
      <select name={name} defaultValue={initialValue ?? ""} required={isRequired}>
        <option value="">— Chọn phương án —</option>
        {spec.enum.map((value) => (
          <option key={value} value={value}>
            {enumLabels[value] || value}
          </option>
        ))}
      </select>
    );
  }
  if (kind === "textarea") {
    return (
      <textarea
        name={name}
        defaultValue={initialValue || ""}
        required={isRequired}
        rows={3}
        minLength={spec?.minLength}
        maxLength={spec?.maxLength}
        placeholder={
          name === "reason"
            ? "Trình bày rõ mục đích, bối cảnh và nhu cầu thực tế…"
            : undefined
        }
      />
    );
  }
  if (kind === "number" && isCurrencyField(name)) {
    return (
      <CurrencyInput
        name={name}
        initialValue={initialValue}
        isRequired={isRequired}
        min={spec?.minimum}
        max={spec?.maximum}
      />
    );
  }
  return (
    <input
      name={name}
      type={kind}
      required={isRequired}
      min={kind === "number" ? spec?.minimum : undefined}
      max={kind === "number" ? spec?.maximum : undefined}
      minLength={kind === "text" ? spec?.minLength : undefined}
      maxLength={kind === "text" ? spec?.maxLength : undefined}
      step={kind === "number" ? 1 : undefined}
      defaultValue={initialValue ?? ""}
      placeholder={
        name === "title"
          ? "Nhập tiêu đề ngắn gọn, dễ nhận diện (ví dụ: Xin nghỉ phép 2 ngày đầu tháng 11)"
          : undefined
      }
    />
  );
}

/** `start` ({ type, label, title, preset }) opens a form directly, e.g. from the AI suggestions or RequestTypeMenu. */
export default function RequestEditor({ initial, start, onDone, onCancel }) {
  const [type, setType] = useState(initial?.type_code || start?.type || ""),
    [record, setRecord] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [files, setFiles] = useState([]),
    [notice, setNotice] = useState("");
  const [catalog, setCatalog] = useState([]);
  const [menu, setMenu] = useState([]);
  const [chosenLabel, setChosenLabel] = useState(start?.label || "");
  const [stage, setStage] = useState(initial?.id || start?.type ? "form" : "choose");
  const [colleagues, setColleagues] = useState([]);
  // Catalogue options per type; null while loading so code fields never
  // render as text boxes that a select then replaces (losing typed input).
  const [optionsState, setOptionsState] = useState({ type: null, fields: {} });
  const fieldOptions = optionsState.type === type ? optionsState.fields : null;
  const [selectedAppCode, setSelectedAppCode] = useState(
    initial?.payload?.app_code || start?.preset?.app_code || "",
  );
  const [groups, setGroups] = useState([]);
  const [preset, setPreset] = useState(() => start?.preset || {});
  const [evidenceNames, setEvidenceNames] = useState({});
  const formRef = useRef(null);
  const formElementRef = useRef(null);
  const menuRef = useRef(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const createKey = useRef(idempotencyKey());
  const submitKeys = useRef(new Map());
  const [confirmSend, setConfirmSend] = useState(false);
  const [circuitBreaker, setCircuitBreaker] = useState(null);
  // AI tự động under the title: text typed before a switch is carried into the new form.
  const [carry, setCarry] = useState(start?.title ? { title: start.title } : {});
  const [insight, setInsight] = useState({ status: "idle" });
  const [newTypeText, setNewTypeText] = useState("");
  const [catalogVersion, setCatalogVersion] = useState(0);
  const classifyTimer = useRef(null);
  const lastAnalysed = useRef("");
  const dismissedText = useRef("");
  const typeRef = useRef(type);
  const profileRef = useRef({});
  const analyseRef = useRef(() => {});
  const focusTitleAfterSwitch = useRef(false);
  useEffect(() => {
    typeRef.current = type;
  }, [type]);
  useEffect(() => () => clearTimeout(classifyTimer.current), []);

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

  const isTypeBlocked = Boolean(circuitBreaker?.disabled_request_types?.includes(type));
  const typeBlockedNotice =
    circuitBreaker?.disabled_type_notices?.[type] ||
    "Yêu cầu này hiện không thể sử dụng do kết nối API đang bị tắt bởi Quản trị viên.";

  const enrichedMenu = menu.map((m) => {
    const isBlocked = Boolean(circuitBreaker?.disabled_request_types?.includes(m.code));
    return {
      ...m,
      isBlocked,
      blockedNotice: isBlocked ? circuitBreaker?.disabled_type_notices?.[m.code] : null,
    };
  });

  useEffect(() => {
    let active = true;
    api("/api/v1/meta/request-type-forms")
      .then((result) => {
        if (active) {
          const items = result.items || [];
          setCatalog(items);
          // Menu labels may differ from the type name; keep the name searchable.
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
          if (initial?.id && items.some((item) => item.code === initial.type_code)) {
            setChosenLabel(items.find((item) => item.code === initial.type_code).name);
          }
          setCatalogError("");
        }
      })
      .catch((err) => {
        if (active) setCatalogError(errorText(err));
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initial?.id, initial?.type_code, catalogVersion]);

  useEffect(() => {
    if (stage !== "form") return;
    const handle = requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      formRef.current
        ?.querySelector("input:not([type=hidden]):not([readonly]),select,textarea")
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(handle);
  }, [stage, type]);

  useEffect(() => {
    let alive = true;
    api("/api/v1/meta/colleagues")
      .then((result) => {
        if (alive) setColleagues(result.items || []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!type) return undefined;
    let alive = true;
    api(`/api/v1/integrations/options?type_code=${encodeURIComponent(type)}`)
      .then((result) => {
        if (alive) setOptionsState({ type, fields: result.fields || {} });
      })
      .catch(() => {
        if (alive) setOptionsState({ type, fields: {} });
      });
    return () => {
      alive = false;
    };
  }, [type]);

  const current = catalog.find((entry) => entry.code === type);
  const schema = current?.form_schema;
  const allowedTypes = catalog.map((entry) => entry.code);

  // Keep typing where the user was: back into the title once the switched
  // form is rendered (its fields stay hidden while the options load).
  useEffect(() => {
    if (!focusTitleAfterSwitch.current || fieldOptions === null) return;
    const frame = requestAnimationFrame(() => {
      const title = formElementRef.current?.elements?.namedItem("title");
      if (!title || typeof title.focus !== "function") return;
      focusTitleAfterSwitch.current = false;
      title.focus();
      const end = String(title.value || "").length;
      title.setSelectionRange?.(end, end);
    });
    return () => cancelAnimationFrame(frame);
  }, [type, fieldOptions]);
  const typeName = (code) => catalog.find((entry) => entry.code === code)?.name || types[code] || code;

  function readForm() {
    return formElementRef.current ? [...new FormData(formElementRef.current)] : [];
  }

  /** Open another form, keeping what the user typed (title, reason, …). */
  function switchType(code, { focusTitle = false } = {}) {
    setCarry(carriedValues(readForm(), preset));
    setType(code);
    setPreset({});
    setSelectedAppCode("");
    setChosenLabel(typeName(code));
    setError("");
    setInsight((prev) => ({ ...prev, suggestion: null }));
    lastAnalysed.current = "";
    // The new form's fields appear once its options are loaded (see effect below).
    focusTitleAfterSwitch.current = focusTitle;
  }

  /** Classify the title/reason and score the risk; suggest (never switch to) a better matching form. */
  async function analyse() {
    if (!formElementRef.current) return;
    const values = Object.fromEntries(readForm());
    const text = intentText(values);
    const currentType = typeRef.current;
    const amount = Number(values.amount_vnd) || 0;
    if (!text) {
      lastAnalysed.current = "";
      setInsight({ status: "idle" });
      return;
    }
    const key = `${currentType}|${amount}|${text}`;
    if (key === lastAnalysed.current) return;
    lastAnalysed.current = key;
    setInsight((prev) => ({ ...prev, status: "running" }));
    const { lifecycle, riskWeight } = profileRef.current;
    const [classified, scored] = await Promise.allSettled([
      api("/api/v1/ai/classify", {
        method: "POST",
        silent: true,
        body: JSON.stringify({
          title: String(values.title || values.reason || "").trim(),
          description: values.title ? String(values.reason || "").trim() : "",
        }),
      }),
      api("/api/v1/ai/risk-score", {
        method: "POST",
        silent: true,
        body: JSON.stringify(riskPayload(currentType, amount, lifecycle, riskWeight)),
      }),
    ]);
    // The user kept typing meanwhile: a newer analysis decides.
    if (lastAnalysed.current !== key) return;
    const result = classified.status === "fulfilled" ? classified.value.data : null;
    const risk = scored.status === "fulfilled" ? scored.value.data : null;
    // The AI helper is optional: a failed call never blocks the form and is retried on the next input.
    if (!result || !risk) lastAnalysed.current = "";
    setInsight({
      status: "done",
      text,
      classify: result,
      risk,
      newNeed: isNewNeed(result),
      offerNew: offerNewType(result),
      failed: !result || !risk || Boolean(result.fallback_used || risk.fallback_used),
      suggestion: record
        ? null
        : decideTypeSwitch({ result, currentType, allowedTypes, dismissed: dismissedText.current === text }),
    });
  }

  function onFormInput() {
    // Any field may matter (title/reason for the type, the amount for the risk); analyse() skips repeats.
    clearTimeout(classifyTimer.current);
    classifyTimer.current = setTimeout(analyse, 900);
  }

  /** Open a form from the catalogue (or an AI suggestion), optionally with text already typed. */
  function chooseType(choice, carryValues = {}) {
    setType(choice.code);
    setPreset(choice.preset || {});
    setSelectedAppCode(choice.preset?.app_code || "");
    setChosenLabel(choice.label);
    setStage("form");
    setError("");
    setCarry(carryValues);
    resetInsight();
  }

  function resetInsight() {
    setInsight({ status: "idle" });
    lastAnalysed.current = "";
    dismissedText.current = "";
  }

  const formFields = schema?.properties
    ? orderFormFields(Object.entries(schema.properties))
        .filter(([name]) => name !== "department_id")
        .map(([name, spec]) => {
          const legacy = fields[type]?.find(([field]) => field === name);
          const label =
            current?.field_labels?.[name] ||
            legacy?.[1] ||
            fieldLabels[name] ||
            resolveFieldLabel(name);
          const inputType =
            spec.type === "integer" || spec.type === "number"
              ? "number"
              : spec.format === "date"
                ? "date"
                : "text";
          const isLongText =
            legacy?.[2] === "textarea" ||
            ["reason", "description", "explanation", "task_description", "issue_description", "wfh_plan", "change_log", "rollback_plan", "specs", "specification"].includes(name);
          return [
            name,
            label,
            isEvidenceField(name) && spec.type === "string"
              ? "evidence"
              : isLongText && inputType === "text" && !Array.isArray(spec?.enum)
                ? "textarea"
                : inputType,
            spec,
          ];
        })
    : (fields[type] || [])
        .filter(([name]) => name !== "department_id")
        .map(([name, label, kind]) => [name, label, kind, {}]);

  const insightAnchor = ["title", "reason"].find((name) => formFields.some(([field]) => field === name)) || null;
  const riskWeight = current?.risk_weight || typeLevels[type]?.risk_weight;
  const formReady = stage === "form" && fieldOptions !== null;
  useEffect(() => {
    profileRef.current = { lifecycle: current?.lifecycle, riskWeight };
    analyseRef.current = analyse;
  });
  // A form opened with text already in it (from search, after a switch, a saved draft) is analysed at once,
  // once its fields exist (the catalogue may arrive after the options) and are enabled.
  const fieldsReady = formReady && Boolean(insightAnchor) && Boolean(current);
  useEffect(() => {
    if (!fieldsReady) return undefined;
    const timer = setTimeout(() => analyseRef.current(), 150);
    return () => clearTimeout(timer);
  }, [fieldsReady, type]);

  const aiBox = (
    <AiAutoInsight
      insight={insight}
      nameOf={(code, fallback) => {
        const name = typeName(code);
        return name !== code ? name : fallback || code;
      }}
      onSwitch={record ? undefined : (code) => switchType(code, { focusTitle: true })}
      onDismiss={() => {
        dismissedText.current = insight.text;
        setInsight((prev) => ({ ...prev, suggestion: null }));
      }}
      onNewType={
        record
          ? undefined
          : () => {
              const values = Object.fromEntries(readForm());
              setNewTypeText(String(values.title || values.reason || "").trim().slice(0, 120));
            }
      }
    />
  );

  useEffect(() => {
    if (!initial?.id) return;
    let active = true;
    api(`/api/v1/requests/${initial.id}/history`)
      .then((data) => {
        if (active) setFiles(data.draft_attachments || []);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [initial?.id]);

  async function removeFile(id) {
    setBusy(true);
    setError("");
    try {
      const result = await command(
        `request-drafts/${record.id}/attachments/${id}`,
        { expected_version: record.lock_version },
        "DELETE",
      );
      setRecord({ ...record, lock_version: result.lock_version });
      setFiles(files.filter((f) => f.id !== id));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function save(e) {
    e.preventDefault();
    const send = e.nativeEvent.submitter?.value === "send";
    // Submission starts the approval workflow; confirm first. Field values stay in the form.
    if (send) { setConfirmSend(true); return; }
    void persist(e.currentTarget, false);
  }

  async function persist(form, send) {
    if (send && isTypeBlocked) {
      setError(typeBlockedNotice);
      return;
    }
    const payload = Object.fromEntries(new FormData(form));
    delete payload.file;
    for (const [name, , kind] of formFields) {
      if (kind === "evidence") {
        delete payload[`evidence_${name}`];
        delete payload[name];
        const previous = evidenceNames[name] || initial?.payload?.[name];
        if (previous) payload[name] = previous;
      }
    }
    if (schema?.properties?.title) {
      const generated = chosenLabel || current?.name || types[type] || type;
      const typedTitle = String(payload.title || "").trim();
      payload.title =
        typedTitle ||
        initial?.payload?.title ||
        `${generated} - ${new Date().toLocaleDateString("vi-VN")}`;
    }
    if (schema?.properties?.department_id && current?.department_id) {
      payload.department_id = current.department_id;
    }
    for (const [name, , kind] of formFields) {
      if (kind === "number") {
        const cleaned = isCurrencyField(name) ? parseDigits(payload[name]) : payload[name];
        if (cleaned === "" || cleaned === undefined) delete payload[name];
        else payload[name] = Number(cleaned);
      } else if (!payload[name]) {
        delete payload[name];
      }
    }
    if (!current || !type) {
      setError(
        "Loại yêu cầu chưa có cấu hình đã công bố hoặc bạn chưa được cấp quyền tạo loại này.",
      );
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let r = record;
      if (!r) {
        r = (
          // L4: creating the draft row is an internal step; the PATCH below
          // reports "Đã lưu bản nháp" once.
          await command(
            "request-drafts",
            { type_code: type },
            "POST",
            createKey.current,
            { silent: true },
          )
        ).request;
        setRecord(r);
      }
      let uploaded = [...files];
      const incoming = [];
      for (const [name, , kind] of formFields) {
        if (kind === "evidence") {
          const field = form.elements[`evidence_${name}`];
          if (field?.files?.length) {
            incoming.push({ name, file: field.files[0], element: field });
          }
        }
      }
      const general = form.elements.file;
      if (general?.files?.length) {
        incoming.push({ name: null, file: general.files[0], element: general });
      }
      if (uploaded.length + incoming.length > 5) {
        throw new Error("Mỗi hồ sơ chỉ đính kèm tối đa 5 tệp tài liệu.");
      }
      // NOSONAR javascript:S9382
      for (const { name, file, element } of incoming) {
        if (file.size > 10485760) {
          throw new Error("Dung lượng mỗi tệp không được vượt quá 10 MB.");
        }
        const body = new FormData();
        body.append("file", file);
        const result = await api(`/api/v1/request-drafts/${r.id}/attachments`, {
          method: "POST",
          body,
        });
        uploaded.push(result.attachment);
        if (name) {
          const filename = result.attachment.original_name || file.name;
          payload[name] = filename;
          setEvidenceNames((previous) => ({ ...previous, [name]: filename }));
        }
        element.value = "";
      }
      setFiles(uploaded);
      if (uploaded.some((f) => f.scan_state !== "CLEAN")) {
        throw new Error(
          "Tệp đang chờ kiểm tra an toàn hoặc chưa hợp lệ. Nhấn Kiểm tra tệp rồi thử lại.",
        );
      }
      const body = { expected_version: r.lock_version, payload };
      const monetaryAmount =
        payload.amount_vnd ??
        payload.amount ??
        payload.estimated_budget ??
        payload.refund_amount ??
        payload.contract_value ??
        payload.estimated_cost ??
        payload.estimated_price ??
        payload.deal_value_vnd ??
        payload.salary_budget_vnd ??
        payload.residual_value_vnd;
      if (
        (type === "EQUIPMENT" && payload.amount_vnd) ||
        (typeof monetaryAmount === "number" &&
          Number.isInteger(monetaryAmount) &&
          monetaryAmount > 0 &&
          !["LEAVE", "ACCESS"].includes(type))
      ) {
        body.amount_vnd = payload.amount_vnd || monetaryAmount;
      }
      // When sending, the submit toast is the only one the user needs.
      const saved = await command(`request-drafts/${r.id}`, body, "PATCH", undefined, {
        silent: send,
      });
      r = {
        ...r,
        lock_version: saved.request?.lock_version ?? saved.lock_version ?? r.lock_version,
      };
      setRecord(r);
      if (send) {
        const versionKey = `${r.id}:${r.lock_version}`;
        if (!submitKeys.current.has(versionKey)) {
          submitKeys.current.set(versionKey, idempotencyKey());
        }
        try {
          await command(
            "requests/submit",
            {
              request_id: r.id,
              expected_version: r.lock_version,
              type_code: type,
              viewed_release_id: current?.release_id,
              payload,
            },
            "POST",
            submitKeys.current.get(versionKey),
          );
        } catch (submitError) {
          if (
            submitError?.message !== "REQUEST_TIMEOUT_UNKNOWN" &&
            !(submitError instanceof TypeError)
          ) {
            throw submitError;
          }
          const latest = await api(`/api/v1/requests/${r.id}`).catch(() => null);
          if (
            !latest?.request ||
            ["DRAFT", "NEEDS_INFO"].includes(latest.request.status)
          ) {
            throw submitError;
          }
          notify("Yêu cầu đã được gửi thành công (đã xác nhận lại với máy chủ)");
        }
        onDone(r.id);
      } else {
        setNotice("Đã lưu bản nháp. Bạn có thể tiếp tục chỉnh sửa hoặc gửi phê duyệt.");
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function checkFiles() {
    setBusy(true);
    try {
      const next = await Promise.all(
        files.map(
          async (f) => (await api(`/api/v1/attachments/${f.id}`)).attachment,
        ),
      );
      setFiles(next);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="section-head">
        <div>
          <p className="eyebrow">HỒ SƠ ĐỀ XUẤT</p>
          <h2>
            {record ? "Chỉnh sửa " + (record.code || "bản nháp") : "Tạo yêu cầu mới"}
          </h2>
        </div>
        <button type="button" className="secondary" onClick={onCancel}>
          Quay lại
        </button>
      </div>
      {catalogLoading && (
        <output className="ds-loading" aria-live="polite" aria-busy="true">
          <span className="sr-only">Đang tải danh mục biểu mẫu và quyền tạo đơn…</span>
          <CardGridSkeleton count={6} />
        </output>
      )}
      {catalogError && (
        <p role="alert" className="error">
          Không tải được danh mục: {catalogError}
        </p>
      )}
      {!catalogLoading && !catalogError && stage === "choose" && (
        <div ref={menuRef}>
          <RequestTypeMenu
            options={enrichedMenu}
            groups={groups}
            disabled={busy}
            onSelect={(choice) => chooseType(choice)}
            onStartType={(suggestion, title) => {
              const item = enrichedMenu.find((entry) => entry.code === suggestion.code && entry.available);
              chooseType(item || { code: suggestion.code, label: suggestion.name }, { title });
            }}
            onNewType={setNewTypeText}
          />
        </div>
      )}
      {stage === "form" && (
        <div ref={formRef} id="request-business-form">
          <div className="request-form-heading">
            <div>
              <p className="eyebrow">BƯỚC 2 / THÔNG TIN NGHIỆP VỤ</p>
              <strong>{chosenLabel || current?.name || types[type] || type}</strong>
              <small>
                Quy trình mẫu {current?.lifecycle || "A"} ·{" "}
                {riskLevels[
                  current?.risk_weight || typeLevels[type]?.risk_weight || 3
                ] || "Cấp 3"}{" "}
                ·{" "}
                {approvalLevels[
                  current?.approval_level || typeLevels[type]?.approval_level || 1
                ] || "Duyệt 1 cấp"}
              </small>
            </div>
            {!record && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setStage("choose");
                  setType("");
                  setPreset({});
                  setSelectedAppCode("");
                  setError("");
                  setCarry({});
                  resetInsight();
                  requestAnimationFrame(() =>
                    menuRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
                  );
                }}
              >
                ← Đổi loại yêu cầu
              </button>
            )}
          </div>
          {record?.code ? (
            <div className="request-generated-code">
              Mã hồ sơ: <strong>{record.code}</strong>
            </div>
          ) : (
            <p className="request-requester-note">
              Mã hồ sơ sẽ được hệ thống cấp tự động ngay khi lưu nháp hoặc gửi phê duyệt.
              Thông tin người đề nghị, phòng ban và tuyến duyệt được xác định tự động theo
              quy chế hiện hành.
            </p>
          )}
        </div>
      )}
      {isTypeBlocked && (
        <div className="eas-circuit-breaker-alert" role="alert">
          <div className="eas-cb-alert-icon">⚠️</div>
          <div className="eas-cb-alert-body">
            <h4 className="eas-cb-alert-title">TẠM NGƯNG TIẾP NHẬN YÊU CẦU NÀY</h4>
            <p className="eas-cb-alert-msg">{typeBlockedNotice}</p>
            <div className="eas-cb-alert-badge">
              Kết nối hệ thống tích hợp đang tạm ngắt
            </div>
          </div>
        </div>
      )}
      {stage === "form" && (
        <form
          ref={formElementRef}
          onSubmit={save}
          onInput={onFormInput}
          key={`${type}:${chosenLabel}`}
        >
          <fieldset
            disabled={
              busy ||
              catalogLoading ||
              Boolean(catalogError) ||
              (!current && !fields[type]?.length)
            }
          >
            {fieldOptions === null && (
              <p className="muted" role="status">Đang tải danh mục…</p>
            )}
            {fieldOptions !== null && !insightAnchor && aiBox}
            <div className="form-grid" hidden={fieldOptions === null}>
              {fieldOptions !== null && formFields.map(([name, label, kind, spec]) => {
                const isReq = Boolean(schema?.required?.includes(name));
                const field = (
                  <label
                    key={type + name}
                    className={kind === "textarea" || name === "title" ? "wide" : ""}
                  >
                    <span className="label-text">
                      {label}
                      {isReq && (
                        <span className="ds-required-mark" aria-hidden="true">
                          {" "}
                          *
                        </span>
                      )}
                    </span>
                    <FormFieldControl
                      name={name}
                      kind={kind}
                      spec={spec}
                      isRequired={isReq}
                      initialValue={preset[name] ?? carry[name] ?? initial?.payload?.[name]}
                      evidenceName={evidenceNames[name]}
                      colleagues={colleagues}
                      fieldOptions={fieldOptions}
                      locked={name in preset}
                      selectedAppCode={selectedAppCode}
                      onAppCodeChange={setSelectedAppCode}
                    />
                  </label>
                );
                if (name !== insightAnchor) return field;
                // The automatic AI box sits right under the title (or the reason when a form has no title).
                return (
                  <Fragment key={type + name}>
                    {field}
                    {aiBox}
                  </Fragment>
                );
              })}
            </div>
            <div className="upload-box">
              <label>
                Tài liệu đính kèm bổ sung (PDF, JPG, PNG · tối đa 10 MB / tệp)
                <input
                  name="file"
                  type="file"
                  accept="application/pdf,image/jpeg,image/png"
                />
              </label>
              <p className="muted">
                {/* L6: the quote/invoice hint only concerns money requests. */}
                {["PAYMENT", "PROCUREMENT"].includes(current?.category) &&
                  "Đề nghị mua sắm hoặc thanh toán chi phí cần đính kèm báo giá / hóa đơn hợp lệ. "}
                Tệp đã gửi được lưu trữ theo từng phiên bản hồ sơ.
              </p>
              {files.map((f) => (
                <p key={f.id}>
                  {f.original_name || "Tệp đính kèm"} <Badge value={f.scan_state} />{" "}
                  <button
                    type="button"
                    className="link"
                    onClick={() => removeFile(f.id)}
                  >
                    Bỏ khỏi bản nháp
                  </button>
                </p>
              ))}
              {files.length > 0 && (
                <button type="button" className="secondary" onClick={checkFiles}>
                  Kiểm tra trạng thái tệp
                </button>
              )}
            </div>
            <RoutePreview
              type={type}
              getValues={() =>
                formElementRef.current
                  ? Object.fromEntries(new FormData(formElementRef.current))
                  : {}
              }
            />
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {notice && <output className="success">{notice}</output>}
            <div className="form-actions">
              {/* A draft may be incomplete: skip the browser's required checks
                  (the server validates drafts without required fields). */}
              <button
                type="submit"
                name="action"
                value="draft"
                className="secondary"
                formNoValidate
                disabled={fieldOptions === null}
              >
                Lưu bản nháp
              </button>
              <button
                type="submit"
                name="action"
                value="send"
                disabled={busy || isTypeBlocked || fieldOptions === null}
                title={isTypeBlocked ? typeBlockedNotice : undefined}
                className={isTypeBlocked ? "btn-disabled-circuit-breaker" : ""}
              >
                {busy
                  ? "Đang xử lý…"
                  : isTypeBlocked
                    ? "Không thể gửi (API bị ngắt)"
                    : initial?.status === "NEEDS_INFO"
                      ? "Gửi lại phê duyệt"
                      : "Gửi phê duyệt"}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {confirmSend && (
        <ConfirmDialog
          title={
            initial?.status === "NEEDS_INFO"
              ? "Gửi lại yêu cầu phê duyệt?"
              : "Xác nhận gửi yêu cầu phê duyệt?"
          }
          message="Sau khi gửi, hồ sơ sẽ được chuyển trực tiếp tới người phê duyệt theo tuyến dự kiến và không thể tự ý chỉnh sửa trừ khi có yêu cầu bổ sung."
          confirmLabel="Gửi phê duyệt"
          onClose={() => setConfirmSend(false)}
          onConfirm={async () => {
            setConfirmSend(false);
            await persist(formElementRef.current, true);
          }}
        />
      )}
      {newTypeText && (
        <NewTypeDialog
          text={newTypeText}
          onClose={() => setNewTypeText("")}
          onStart={({ type: code, label, title }) => {
            setNewTypeText("");
            // The new type joins the catalogue: reload it, then open its form with the typed text.
            setCatalogVersion((value) => value + 1);
            if (stage === "form") {
              switchType(code, { focusTitle: true });
              setChosenLabel(label);
            } else chooseType({ code, label }, { title });
          }}
        />
      )}
    </section>
  );
}
