# StudyChill

StudyChill là tiện ích cho Chrome và Brave để quét, xem trước và tải hàng loạt tài liệu Moodle. Tiện ích dùng phiên đăng nhập đang có trong trình duyệt và lưu dữ liệu trên máy theo từng trường và tài khoản.

## Cài trên Chrome hoặc Brave

1. Tải **`StudyChill-v0.1.0.zip`** rồi giải nén vào một thư mục bạn sẽ giữ lại. [Tải gói cài đặt](https://github.com/leanhxuan-se/study-chill/releases/download/v0.1.0/StudyChill-v0.1.0.zip)
2. Mở `chrome://extensions` hoặc `brave://extensions` và bật **Chế độ dành cho nhà phát triển**.
3. Chọn **Tải tiện ích đã giải nén** rồi chọn thư mục chứa `manifest.json`.

Khi cập nhật, tải ZIP mới từ mục Releases, giải nén đè vào thư mục đã cài rồi bấm **Tải lại** trên thẻ StudyChill. [Các phiên bản](https://github.com/leanhxuan-se/study-chill/releases)

## Sử dụng

1. Đăng nhập Moodle của trường rồi mở StudyChill từ tab Moodle. Lần đầu, chọn **Mở cài đặt tải xuống** và tắt **Hỏi vị trí lưu từng tệp trước khi tải xuống**. Mở lại StudyChill, đánh dấu xác nhận rồi bấm **Vào StudyChill**. Tiện ích sẽ xin quyền truy cập tên miền nếu cần và tự quét danh sách môn.
2. Chọn môn và bấm nút quét. Trong phần **Xem trước**, lọc theo định dạng, mở trang nguồn bằng biểu tượng mắt xích hoặc chọn các tệp muốn tải.
3. Bấm **Tải mục đã chọn** để lưu vào thư mục `UIT` bên trong thư mục tải xuống của trình duyệt. Tiện ích bỏ qua các tệp trùng tên còn trên máy theo lịch sử tải. Dùng **Tải mục đã chọn, bỏ qua lịch sử** nếu muốn tải lại.
4. Xem tiến trình bên dưới danh sách môn. Nếu phiên đăng nhập hết hạn trong khi tải, đăng nhập lại rồi bấm **Tiếp tục**. Nút đồng hồ mở nhật ký và danh sách tệp đã bỏ qua.

Với trường khác, mở StudyChill từ tab Moodle của trường đó.

## Build và kiểm thử từ mã nguồn

Cần Git, Node.js từ phiên bản 20 và npm.

```powershell
git clone https://github.com/leanhxuan-se/study-chill.git
cd study-chill
npm ci
npm run build
```

Nạp thư mục `dist` sau khi build. Chạy `npm test` để chạy các bài kiểm thử đơn vị. Đặt `UIT_TEST_BROWSER` thành đường dẫn tới `chrome.exe` hoặc `brave.exe` trước khi chạy `npm test` để bật kiểm thử tích hợp với Moodle giả lập.
