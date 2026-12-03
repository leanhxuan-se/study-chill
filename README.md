# StudyChill

StudyChill là tiện ích Manifest V3 cho Brave và Chrome để quét, xem trước và tải hàng loạt tài liệu Moodle. Tiện ích dùng phiên đăng nhập đang có trong trình duyệt và lưu danh sách môn, kết quả quét, hàng đợi và lịch sử tải trên máy, theo từng trường và tài khoản.

## Cài và dùng

Cần Git, Node.js 20 trở lên và npm.

```powershell
git clone https://github.com/leanhxuan-se/study-chill.git
cd study-chill
npm ci
npm run build
```

1. Mở `brave://extensions` hoặc `chrome://extensions`, bật **Chế độ dành cho nhà phát triển** và chọn **Tải tiện ích đã giải nén**. Chọn thư mục `dist` của dự án.
2. Đăng nhập Moodle của trường và mở popup lần đầu từ tab đó và chọn **Mở cài đặt tải xuống**. Tắt **Hỏi vị trí lưu từng tệp trước khi tải xuống**, rồi mở lại popup, đánh dấu xác nhận và bấm **Vào StudyChill**. Khi bấm **Vào StudyChill**, extension dùng địa chỉ Moodle của tab (kể cả đường dẫn như `/moodle/`), xin quyền cho tên miền trường nếu cần và tự quét danh sách môn. Với trường mới, mở popup từ tab Moodle của trường đó. Dữ liệu quét và lịch sử được lưu riêng theo trường và tài khoản.
3. Chọn môn và quét. Trong phần xem trước, bấm biểu tượng mắt xích cạnh tên tệp để mở trang nguồn. Chọn tệp rồi bấm **Tải mục đã chọn**. Extension tự bỏ qua tệp mà lịch sử tải của trình duyệt ghi nhận vẫn còn trên máy với cùng tên, kể cả bản có hậu tố `(1)`, `(2)`. Để tải cả những tệp đó, dùng **Tải mục đã chọn, bỏ qua lịch sử** ngay bên dưới. Tệp được lưu vào `Downloads/UIT`. Nếu tên đã có trong thư mục đích, trình duyệt đặt tên riêng cho bản mới.
4. Bấm nút **đồng hồ** để xem nhật ký xử lý và các tệp đã bỏ qua theo môn và thời điểm. Bấm lại để quay về màn hình chính. Để tải lại, chọn tệp trong phần **Xem trước** rồi bấm **Tải mục đã chọn, bỏ qua lịch sử**. Nếu tệp chưa có trong danh sách xem trước, hãy quét lại môn.
5. Khi quét môn hoặc tải tệp, xem tiến trình bên dưới danh sách môn. Nếu UIT hết phiên trong lúc tải, đăng nhập lại rồi bấm **Tiếp tục** trong thẻ tiến trình.
6. Quét lại để xem phiên bản **Mới**, **Đã đổi**, **Không đổi** và **Chưa xác định**. Có thể lọc định dạng và chọn tải lại từ danh sách xem trước.

## Mẫu đối chiếu

| Môn giả lập | Vị trí và kiểu mục | Kết quả mong đợi |
|---|---|---|
| IT001 · Hệ điều hành | Trang chính, hai buổi, thư mục lồng hai cấp, đề bài có URL thiếu đuôi, trình xem PDF | Tệp tải được về đúng thư mục. Giữ các vị trí của `slide.pdf` và tải một bản cho mỗi nguồn và phiên bản. |
| IT001 · Hệ điều hành | Liên kết ngoài, diễn đàn, bài nộp riêng tư và tệp chưa rõ định dạng | Ẩn các mục này trong phần xem trước. |
| IT002 · Hệ điều hành | 30 tệp, một mục hết phiên sau khi gửi lượt tải và một mục 404 | Đợt tải giữ đúng trạng thái khi mở lại. Đăng nhập lại để tiếp tục, cuối cùng có 29 tệp hoàn tất và một lỗi 404. |
| IT003 · Đồng bộ | 20 tệp có phiên bản, thêm một tệp và đổi phiên bản một tệp | Đợt sau tải tệp mới, bỏ qua bản cập nhật còn trùng tên trên máy. Khi quét lại, bản cập nhật vẫn mang nhãn Đã đổi. |

## Kiểm thử

```powershell
npm test
$env:UIT_TEST_BROWSER = 'C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe'
npm test
```

Đổi `UIT_TEST_BROWSER` sang đường dẫn `chrome.exe` để chạy cùng bộ ca trên Chrome. Kiểm thử trình duyệt dùng hồ sơ tạm, máy chủ Moodle giả lập trên loopback và thư mục tải tạm. Bản `dist` dùng để cài vẫn trỏ về Courses UIT.

Toàn bộ các ca dưới đây đã chạy đạt trên Brave và Chrome với dữ liệu giả lập. Đợt 30 tệp có 29 tệp hoàn tất và một lỗi 404. Khi mất ID trong dữ liệu lưu, extension tìm lại lượt tải mà trình duyệt đã nhận.

| Ca | Phần được kiểm tra |
|---|---|
| P0-01 | Phân trang danh sách môn theo ID và giữ hai môn trùng tên. |
| P0-02 | Tệp gắn trực tiếp, thư mục lồng, đường dẫn trong đề bài, trình xem PDF, chuyển hướng ra ngoài, hoạt động lạ và vòng liên kết. |
| P0-03 | Tên tiếng Việt, tên Windows dành riêng, đường dẫn dài và tải tệp trùng tên ở hai vị trí. |
| P0-04 | Khôi phục đợt 30 tệp qua lần đóng giao diện và dừng service worker, tìm lại ID lượt tải, xử lý hết phiên và 404. |
| P1-01 / P1-02 | Đối chiếu phiên bản sau khi tải, chống trùng theo nguồn và phiên bản, phân loại tệp thiếu đuôi. |
| P1-03 | Quy tắc thử lại, thời gian chờ, giới hạn số lần và phân biệt lỗi xác thực, lỗi tệp, hủy. |
| TK-01 | Chuyển tài khoản trong lúc tải, dừng lượt tải cũ và đọc vùng dữ liệu riêng của tài khoản mới. |

## Phạm vi xác minh

Các bài kiểm thử dùng HTML và API Moodle giả lập. Để kiểm tra trên Courses UIT, cần đăng nhập và thử với các môn thật có cách tổ chức tài liệu khác nhau. Popup báo **Một số nội dung chưa quét được** khi có lỗi đọc hoặc chạm giới hạn quét. [Courses UIT](https://courses.uit.edu.vn/) · [Nguồn Moodle cho danh sách môn](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/blocks/myoverview/amd/src/repository.js)
