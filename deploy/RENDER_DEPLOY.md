# Hướng dẫn Deploy EAS lên Render (GitHub + Docker Blueprint)

## 1. Cách thức triển khai: Kết hợp GitHub + Docker (`render.yaml`)

Dự án sử dụng **Render Blueprint (`render.yaml`)** kết hợp **GitHub + Docker**:
- **GitHub** là nguồn mã (`https://github.com/PhanQuangHuy2310/DATN`): mỗi khi push lên nhánh `main`, Render tự động pull code và build lại.
- **Docker** là runtime trên Render (`runtime: docker`): Render tự build các Dockerfile có sẵn trong repo (không cần đẩy image lên Docker Hub thủ công).

### Kiến trúc 6 dịch vụ trong `render.yaml` (Region `singapore`, gói `free`)

| Dịch vụ Render | Vai trò | Dockerfile / Runtime |
|---|---|---|
| `eas-datn-redis` | Bộ nhớ đệm & trạng thái bảo mật (rate limit, lock) | Render Key Value (`free`) |
| `eas-datn-mock` | 8 hệ thống tích hợp giả lập (`EAS_SERVICE=mock`) | `api_core/Dockerfile` |
| `eas-datn-ai` | Dịch vụ AI FastAPI (`ENABLE_PADDLE_OCR=false`, dùng Gemini Vision OCR để nhẹ RAM < 512 MB) | `ai_service/Dockerfile` |
| `eas-datn-api` | Lõi Django API + tiến trình nền `run_outbox_worker` chạy kèm bằng role riêng `eas_worker_login` (`EAS_RUN_EMBEDDED_WORKER=true`) | `api_core/Dockerfile` |
| `eas-datn-client` | Cổng Nhân viên (React + Nginx reverse proxy same-origin sang `eas-datn-api`) | `deploy/render/Dockerfile.web_client` |
| `eas-datn-admin` | Cổng Quản trị (React + Nginx reverse proxy same-origin sang `eas-datn-api`) | `deploy/render/Dockerfile.web_admin` |

> **Vì sao 2 cổng frontend dùng Docker Nginx thay vì Static Site?**
> Tên miền `*.onrender.com` nằm trong Public Suffix List nên trình duyệt coi hai subdomain là cross-site và sẽ chặn Cookie `HttpOnly; SameSite=Lax` + CSRF nếu gọi thẳng API sang domain khác. Dùng Nginx reverse proxy `/api/` ngay trên cùng tên miền giúp Cookie và CSRF hoạt động 100% same-origin, đồng thời giữ đủ các security headers (CSP, HSTS, X-Frame-Options) và chặn `/api/v1/admin/` trên cổng nhân viên.

---

## 2. Cơ sở dữ liệu & Cơ chế tự động chuyển sang Supabase Cloud

- **Trên Render:** Toàn bộ dịch vụ kết nối thẳng tới **Supabase Cloud** (`emnusiybdkpibtqsplta.supabase.co`, region Sydney `ap-southeast-2`) qua Transaction Pooler cổng `6543` (`sslmode=require`) với 3 tài khoản phân quyền tối thiểu (`eas_backend_login`, `eas_worker_login`, `eas_mock_login`).
- **Trên máy Local:** Trong `project_env.py` đã bổ sung cơ chế tự động kiểm tra: nếu `.env` trỏ tới Supabase Local (`127.0.0.1:55322`) nhưng Supabase Local đang tắt/không kết nối được, hệ thống sẽ **tự động chuyển sang Supabase Cloud** lấy từ các biến `*_FALLBACK` hoặc file cục bộ `.env.supabase_cloud.bak` (file này đã được `.gitignore`, không commit lên Git).

---

## 3. Các bước thao tác Deploy trên Render Dashboard

### Bước 1: Đẩy mã nguồn lên GitHub
Kiểm tra `git status`, commit các tệp triển khai (`render.yaml`, `deploy/render/*`, `project_env.py`, `api_core/container_entry.py`, `api_core/Dockerfile`, `ai_service/Dockerfile`, `api_core/storage.py`, `api_core/mock_sources/service_urls.py`) và `git push origin main`. **Không bao giờ commit `.env` hay `.env.supabase_cloud.bak`.**

### Bước 2: Tạo Blueprint trên Render
1. Đăng nhập [https://dashboard.render.com](https://dashboard.render.com).
2. Chọn **New + → Blueprint**.
3. Kết nối kho GitHub `PhanQuangHuy2310/DATN` (nhánh `main`). Render tự đọc `render.yaml`.
4. Ở mục **Environment Group `eas-datn-secrets`**, điền các biến bí mật lấy từ file `.env.supabase_cloud.bak` trên máy cục bộ của bạn (không dán vào Git):
   - `EAS_API_DATABASE_URL`: DSN `eas_backend_login.<ref>@aws-0-ap-southeast-2.pooler.supabase.com:6543/postgres?sslmode=require`
   - `EAS_WORKER_DATABASE_URL`: DSN `eas_worker_login.<ref>@...`
   - `EAS_MOCK_DATABASE_URL`: DSN `eas_mock_login.<ref>@...`
   - `EAS_SUPABASE_URL`: `https://emnusiybdkpibtqsplta.supabase.co`
   - `EAS_SUPABASE_SECRET_KEY`: secret key của Supabase Cloud (server-only)
   - `EAS_DJANGO_SECRET_KEY`: chuỗi ngẫu nhiên >= 50 ký tự
   - `INTERNAL_API_SECRET`: chuỗi ngẫu nhiên >= 32 ký tự
   - `EAS_WORKER_INTERNAL_SECRET`: chuỗi ngẫu nhiên >= 32 ký tự
   - `EAS_MOCK_API_SECRET`: chuỗi ngẫu nhiên >= 32 ký tự
   - `GEMINI_API_KEY` / `GEMINI_API_KEYS`: khóa Gemini (tùy chọn cho tóm tắt AI & OCR Vision)
   - `EAS_EMAIL_HOST`, `EAS_EMAIL_USER`, `EAS_EMAIL_PASSWORD`, `EAS_EMAIL_FROM`: cấu hình SMTP (tùy chọn)
5. Nhấn **Apply** để Render tự tạo và build cả 6 dịch vụ.

### Bước 3: Kiểm tra tên miền nếu Render thêm hậu tố
Nếu tên dịch vụ nào bị trùng toàn cầu trên Render và được gắn hậu tố (ví dụ `eas-datn-api-xxxx.onrender.com`), chỉ cần vào **Environment** của các dịch vụ liên quan cập nhật lại đúng URL thực tế:
- `eas-datn-client` & `eas-datn-admin`: biến `EAS_API_UPSTREAM`, `VITE_ADMIN_PORTAL_URL`, `VITE_CLIENT_PORTAL_URL`
- `eas-datn-api`: biến `DJANGO_CSRF_TRUSTED_ORIGINS`, `EAS_ADMIN_PORTAL_URL`, `EAS_AI_SERVICE_URL`, `EAS_MOCK_API_URL`
- `eas-datn-ai`: biến `EAS_API_INTERNAL_URL`, `EAS_MOCK_API_URL`

### Bước 4: Kiểm tra sau khi Deploy xong
1. Mở `https://eas-datn-api.onrender.com/health/db` → xác nhận `status: "ok"`, đủ bảng `eas.*`, `mock_systems_api_reachable: true`.
2. Mở `https://eas-datn-ai.onrender.com/health` → xác nhận trả `200 OK`.
3. Mở Cổng Nhân viên `https://eas-datn-client.onrender.com` và Cổng Quản trị `https://eas-datn-admin.onrender.com` để đăng nhập thử.

> **Lưu ý gói Free của Render:** Các web service gói Free sẽ tự ngủ sau 15 phút không có truy cập; lượt mở đầu tiên sau khi ngủ mất khoảng 30–50 giây để đánh thức container. Nếu cần chạy mượt 24/7 khi bảo vệ đồ án, có thể nâng cấp tạm sang gói `Starter` và tách riêng dịch vụ `worker` (`EAS_RUN_EMBEDDED_WORKER=false`).
