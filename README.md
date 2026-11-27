# TREXHUB Dashboard — Full Upgrade

Dashboard quản trị Owner/Admin, Boss Manager, Webhook Manager, File Manager và Render Persistent Disk. Giao diện responsive cho điện thoại và máy tính.

## Những gì đã nâng cấp

- Phiên đăng nhập được lưu trong `store.json` trên Persistent Disk; đăng xuất, khóa/xóa Admin sẽ thu hồi phiên.
- Cookie phiên `HttpOnly`, `Secure` trên production, `SameSite=Strict`; CSRF token cho mọi thao tác thay đổi dữ liệu.
- Giới hạn đăng nhập, giới hạn JSON body, Helmet/CSP, không tiết lộ lỗi hay URL Webhook.
- Owner tạo Admin, cấp/sửa quyền, khóa/mở khóa và xóa Admin. Backend kiểm tra quyền cho từng API.
- Upload tối đa 10 tệp/lần, 20 MB/tệp, tổng quota mặc định 500 MB (đổi bằng `MAX_STORAGE_MB`); allowlist phần mở rộng, kiểm tra chữ ký ảnh/ZIP và JSON; tên lưu trên máy chủ được random; tải xuống dạng attachment.
- Ghi dữ liệu atomic; nếu JSON store bị hỏng, ứng dụng dừng thay vì tự tạo DB rỗng ghi đè dữ liệu cũ.
- Boss có thể bật/tắt/xóa; xóa Boss sẽ xóa webhook gắn với Boss đó.
- Webhook được giữ ở backend, không trả URL bí mật về trình duyệt.
- API upstream chỉ kiểm tra kết nối trang chủ. Không tự gọi endpoint quản lý chưa được xác minh.

## Triển khai mới từ đầu trên Render

### 1. Chuẩn bị GitHub

1. Tải và giải nén ZIP source.
2. Tạo repository GitHub mới, để chế độ **Private**.
3. Upload toàn bộ nội dung thư mục `TREXHUB-Dashboard` lên thư mục gốc repository. `render.yaml` phải nằm ngay ở gốc.
4. Kiểm tra `.env` không được upload. Chỉ có `.env.example` mẫu.

### 2. Tạo Web Service

1. Đăng nhập Render và chọn **New → Blueprint**.
2. Kết nối GitHub repository vừa tạo.
3. Render đọc `render.yaml`, tạo Web Service và Persistent Disk mount tại `/var/data`.
4. Blueprint đang chọn gói `starter` vì dịch vụ cần Persistent Disk. Nếu tài khoản không hỗ trợ gói đó, Render sẽ báo; chọn một web-service plan có hỗ trợ Persistent Disk trước khi deploy. Không dùng ephemeral filesystem để lưu dữ liệu cần giữ lâu dài.

### 3. Cấu hình Environment

Trong Render → service → **Environment**, điền:

| Key | Giá trị |
|---|---|
| `NODE_ENV` | `production` |
| `DATA_DIR` | `/var/data` |
| `MAX_STORAGE_MB` | `500` (quota ứng dụng, không phải dung lượng disk Render) |
| `OWNER_USERNAME` | Username Owner mới, 3–32 ký tự: chữ/số/`_ . -` |
| `OWNER_PASSWORD` | Mật khẩu riêng, tối thiểu 14 ký tự |
| `SESSION_SECRET` | Chuỗi ngẫu nhiên ít nhất 48 ký tự; có thể dùng Generate Value |
| `TREXHUB_API_URL` | `https://bloxfruit-boss-api-hi67.onrender.com` |
| `TREXHUB_API_KEY` | Chỉ điền nếu API upstream thực sự yêu cầu |
| `TREXHUB_API_KEY_HEADER` | `x-api-key` trừ khi tài liệu API yêu cầu header khác |

Không dùng lại mật khẩu đã từng gửi trong chat. Không đặt mật khẩu, API key hoặc Webhook trong source code/GitHub.

### 4. Deploy và kiểm tra

1. Bấm **Deploy** hoặc **Manual Deploy → Deploy latest commit**.
2. Mở **Logs**. Khi thấy `TREXHUB Dashboard listening on ...` là Node server đã khởi động.
3. Mở `https://TEN-SERVICE.onrender.com/api/health`. Kết quả hợp lệ có `ok: true`.
4. Mở URL website và đăng nhập bằng Owner vừa đặt trong Environment.
5. Tạo thử một Admin với mật khẩu mạnh, cấp quyền tối thiểu cần thiết.
6. Upload thử một tệp TXT/JSON nhỏ, tải xuống lại, rồi kiểm tra sau một lần redeploy để xác nhận Persistent Disk giữ file.

### 5. Cập nhật về sau

- Sửa source trên GitHub rồi push commit; Render tự deploy nếu bật Auto-Deploy.
- Không xóa Persistent Disk khi redeploy hoặc tạo service mới nếu muốn giữ dữ liệu.
- Trước khi thay đổi lớn, tải bản sao lưu `store.json` và thư mục `uploads` từ môi trường lưu trữ bằng quy trình quản trị phù hợp. Persistent Disk không thay thế backup.

## Chức năng và phân quyền

- **Owner:** toàn quyền; tạo Admin, sửa quyền, khóa/mở khóa, xóa Admin.
- **Admin:** chỉ thấy mục được cấp quyền. Quyền được xác minh ở backend, không chỉ ẩn giao diện.
- `files.read`, `files.upload`, `files.delete`
- `boss.manage`, `webhooks.manage`, `users.read`, `logs.read`
- Không có đăng ký công khai.

## Lưu ý về API và Webhook

Dashboard hiện quản lý danh sách Boss/Webhook nội bộ và kiểm tra khả năng truy cập trang chủ API. URL `https://bloxfruit-boss-api-hi67.onrender.com/` chưa cung cấp tài liệu endpoint đọc/ghi Boss hoặc webhook trong source này. Vì vậy không được đoán endpoint hay tuyên bố Dashboard đã đồng bộ dữ liệu lên API. Muốn kết nối thật, cần endpoint contract hoặc source API: method, path, headers/auth, request body và response mẫu.

Webhook URL là bí mật. Dashboard chỉ lưu và báo trạng thái đã cấu hình; bản này không tự gửi webhook thử hoặc gọi URL tùy ý từ server.

## Local test (không phải production)

```bash
cp .env.example .env
# sửa OWNER_USERNAME, OWNER_PASSWORD, SESSION_SECRET trong .env
npm install
npm start
```

Mở `http://localhost:10000`. Local mode không bật cờ Secure cho cookie; không dùng cấu hình local làm môi trường public production.

## Giới hạn hiện tại

- Metadata đang dùng JSON file, phù hợp dashboard nhỏ/ít thao tác đồng thời. Nếu nhiều admin cùng ghi liên tục, nên chuyển sang PostgreSQL.
- Upload được kiểm tra định dạng cơ bản nhưng chưa có antivirus/malware scanning. Không chạy file Lua, ZIP hay nội dung upload trên server.
- Dung lượng disk Render phụ thuộc plan và cấu hình disk; hãy theo dõi dung lượng và sao lưu định kỳ.
