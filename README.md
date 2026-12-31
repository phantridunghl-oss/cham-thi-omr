# Chấm Thi Trắc Nghiệm OMR (PWA Ngoại Tuyến) — v2.34.12

Ứng dụng web tiến bộ (PWA) chấm phiếu trả lời trắc nghiệm **thuần JavaScript + HTML5 Canvas 2D**, hoạt động **100% ngoại tuyến** trên điện thoại và máy tính, không cần máy chủ, dữ liệu lưu riêng tư ngay trên thiết bị.

---

## Tính năng chính

- **Lõi nhận diện OMR thuần JS (không cần OpenCV):** tự động cân bằng sáng cục bộ, bắt 4 ô định vị góc (hỗ trợ cả ô vuông đặc lẫn ô tách đôi `||` trên bản in photo), nắn phẳng phối cảnh, tự xoay chiều 180°/90°, bỏ qua mực đỏ chấm tự luận và tự căn chỉnh từng khối ô tròn (`snapBlocks`).
- **17 mẫu phiếu chuẩn có sẵn + tự thiết kế mẫu ngoài:**
  - **THPT 2025 (3 phần):** 40 ABCD • 8 Đúng/Sai • 6 Trả lời ngắn
  - **Bộ GD&ĐT 3 phần (40 - 8 - 6):** khớp tọa độ phiếu in sẵn chuẩn Bộ GD&ĐT
  - **QM 2025 - A4 (12 - 4 - 6):** khớp cả bản gốc `12–4–6` và bản rút gọn `12–2–4`
  - **THCS / Kiểm tra định kỳ 2025:** 28 ABCD • 4 Đúng/Sai • 4 Trả lời ngắn
  - **Các mẫu ABCD truyền thống & kiểm tra nhanh:** 10, 15, 20, 25, 30, 40, 45, 50, 60 (Tiếng Anh), 80, 100, 120 câu
  - Tùy chỉnh *Thông tin in trên phiếu* (tên trường, kỳ thi, môn, ngày) và xuất thẳng ra **PDF A4**, **Word (.docx)**, **PNG**, **JSON**.
- **Nhập & Xuất mẫu Đáp án linh hoạt:**
  - Chọn tay từng ô, dán nhanh từ Excel, **tải file đáp án `.xlsx` / `.docx` / `.csv`**, hoặc **quét phiếu đáp án mẫu** (tờ phiếu OMR có 4 ô định vị đã tô sẵn đáp án).
  - **Xuất file mẫu đáp án (`.xlsx`, `.docx`, `.csv`)** tạo sẵn 4 mã đề theo đúng số câu của kỳ thi đang chọn (giữ nguyên các đáp án đã nhập sẵn nếu có) để giáo viên điền trên máy tính/điện thoại rồi tải ngược lên app.
- **Nhập & Xuất mẫu Danh sách học sinh:**
  - **Tải file danh sách (`.xlsx`, `.docx`, `.csv`)** hỗ trợ tự nhận diện cột `SBD`, `Họ và tên` (kể cả khi tách `Họ đệm` / `Tên` hoặc có cột `STT`), `Lớp`, hoặc dán nhanh từ Excel.
  - **Xuất file mẫu danh sách (`.xlsx`, `.docx`, `.csv`)** cho giáo viên làm theo.
- **Chấm bài thông minh & Thống kê chi tiết:**
  - Quét trực tiếp bằng Camera (tự chụp khi giữ yên 0,5 giây, đọc điểm bằng giọng nói) hoặc tải hàng loạt ảnh chụp sẵn.
  - Phần II hiển thị rõ cả số ý đúng và số câu trọn ý (VD: `3.5 đ (14/16 ý • 2/4 câu trọn)`).
  - Tự cảnh báo nhầm mẫu phiếu, trùng SBD, tô đúp/mờ, thiếu góc; cho phép bấm sửa trực tiếp trên ảnh kết quả, căn 4 góc thủ công hoặc bật Lưới căn chỉnh tọa độ.
  - Xuất báo cáo nhanh gửi Zalo, bảng điểm **Excel (CSV)**, gói ảnh phiếu trả bài (`.zip`), tệp đáp án luyện tập (`.key.json`) và sao lưu/khôi phục toàn bộ dữ liệu (`.json`).

---

## Quy ước định dạng file Excel / Word / CSV tải lên

### 1. File Đáp án (`.xlsx`, `.docx`, `.csv`)
Bạn có thể bấm **Tải mẫu Excel (.xlsx)**, **Tải mẫu Word (.docx)** hoặc **Mẫu CSV** ngay trong mục **Kỳ thi → 2. Đáp án** để lấy file dựng sẵn 4 mã đề khớp đúng kỳ thi.

| Câu | 101 | 102 | 103 | 104 |
| :--- | :---: | :---: | :---: | :---: |
| **Phần I (điền A, B, C, D)** | | | | |
| 1 | B | C | A | D |
| 2 | C | A | D | B |
| **Phần II (điền ĐSĐS)** | | | | |
| 1 | ĐSĐS | SĐSĐ | ĐĐSS | SSĐĐ |
| **Phần III (điền số, VD: -2,5 hoặc 63,4)** | | | | |
| 1 | 7 | 4 | 2 | -1,5 |
| 2 | 63,4 | 24 | 72,1 | 0,25 |

- Cột 1 là số câu, các cột tiếp theo là từng mã đề (hỗ trợ cả mã 4 số như `0801` → tự chuẩn hóa về `801` theo số cột mã đề của phiếu).
- Lưu ý: định dạng `.xls` / `.doc` đời cũ cần lưu lại thành `.xlsx` / `.docx` trước khi tải lên.

### 2. File Danh sách thí sinh (`.xlsx`, `.docx`, `.csv`)
Bấm **Tải mẫu Excel (.xlsx)**, **Tải mẫu Word (.docx)** hoặc **Mẫu CSV** trong mục **Kỳ thi → 3. Danh sách**:

| SBD | Họ và tên | Lớp |
| :---: | :--- | :---: |
| 1 | Nguyễn Văn A | 10A1 |
| 2 | Nguyễn Văn B | 10A1 |
| 1 | Nguyễn Văn C | 10A2 |

---

## Cách cập nhật lên GitHub Pages

1. Đặt cả hai tệp `omr-grader-pwa-v2_30_1.zip` và `day-len-git-v2_30_1.ps1` vào thư mục `Downloads`.
2. Mở **PowerShell** và chạy:
```powershell
powershell -ExecutionPolicy Bypass -File "$HOME\Downloads\day-len-git-v2_30_1.ps1"
```
3. Mở ứng dụng trên điện thoại/máy tính, bấm vào nhãn phiên bản (VD: `v2.16.0`) trên thanh tiêu đề để xóa bộ nhớ đệm cũ và nạp bản `v2.34.12` mới nhất (dữ liệu đã chấm không bị mất).

---

## Lịch sử phiên bản gần đây

- **v2.34.12:** Tăng tốc chấm bài (-24% đến -30% trên phiếu 3 phần, giữ nguyên 100% kết quả đọc): tối ưu dò thô/tinh & dừng sớm trong `snapBlocks`/`evalShift`, dùng mảng định kiểu & nội suy 2 bước trong `warpPerspectiveCanvas`, tái sử dụng nhị phân hóa giữa các bước, đảm bảo camera trên điện thoại chạy ổn định trong `grade-worker` qua canvas trung gian, và chỉ chụp lại bằng flash khi lỗi rơi vào câu được tính điểm hoặc SBD/mã đề.
- **v2.34.11:** Sửa tay SBD ở màn hình kết quả (khi rời ô hoặc nhấn Enter) sẽ tra lại ngay tên học sinh theo đúng lớp (khớp lỏng `1`/`01`/`000001` trừ khi danh sách có nhiều SBD trùng chuẩn hóa thì chỉ khớp chính xác, không thấy thì hiện `Ngoài danh sách`), cập nhật đồng bộ khung Tổng điểm, bảng điểm, phiếu xuất PDF/ZIP, cảnh báo trùng SBD và lưu lại.
- **v2.34.10:** Thêm tùy biến giao diện trong bảng `Aa` (Sáng / Tối / Theo máy mặc định, không nháy sáng, tự đổi `theme-color`, giữ nguyên màu ảnh phiếu & file xuất), đổi chọn cỡ chữ sang thanh kéo 90%–125% bước 5% kèm nút Mặc định, thêm hiệu ứng nhẹ 150–250ms (tắt khi bật giảm chuyển động); cải thiện nhận diện 4 góc chịu xoay đến 45° và chặn phiếu méo/quá nhỏ.
- **v2.34.9:** Chống báo nhầm tô đúp Phần III khi có bóng (`minFillRatio: 0.14`); bỏ cảnh báo cột trống ở cuối SBD/Mã đề (chỉ cảnh báo cột trống kẹp giữa hai cột đã tô); chuẩn hóa thứ tự đọc điểm (`SBD` → `câu sai` → `điểm từng phần` → `tổng điểm`); quét camera tự bật flash chụp lại 1 lần khi phát hiện ô tô đúp/mờ hoặc lỗi SBD/Mã đề rồi giữ bản ít lỗi hơn và trả flash về trạng thái cũ.
- **v2.34.7:** Cập nhật khung điểm trên phiếu trả bài xuất PDF/ZIP: thêm dòng đầu `Môn <môn> • <tên kỳ thi>`, bỏ chữ *Ngoài danh sách lớp / Chưa khớp tên* (chỉ hiện `Lớp ...` hoặc ẩn nếu không có lớp), tăng chiều cao khung 4 dòng và tự co chữ dài để không đè ô Tổng điểm.
- **v2.34.6:** Tự tắt đèn flash khi đủ sáng (chỉ áp dụng khi flash do app tự bật: sau mỗi 15 giây lúc không có phiếu trong khung sẽ tắt thử 800ms, đo sáng 3 lần, trung bình >= 90 giữ tắt, dưới 90 bật lại ngay, không tự chụp và không hiện thông báo trong lúc tắt thử).
- **v2.34.5:** Khi bật *Âm báo & Đọc điểm* (không bật đọc câu sai), đọc điểm từng phần trước rồi mới đọc SBD và tổng điểm; chống nhận nhầm SBD/Mã đề khi bị bóng đổ (so độ tối theo nền giấy quanh từng ô `paperGray` và yêu cầu `fillRatio >= 0.14`, giữ nguyên cách chấm Phần I–III).
- **v2.34.4:** Gọn giao diện: gộp 4 nút tải file mẫu ở Đáp án và Danh sách học sinh vào menu **Tải file mẫu**; ở Bảng điểm giữ 3 nút chính (**Xuất Excel**, **Xuất phiếu trả bài (.pdf)**, **Sao chép báo cáo (Zalo)**) và gộp các nút còn lại vào menu **Khác** (giữ nguyên toàn bộ tính năng).
- **v2.34.3:** Đổi chế độ camera thường sang tỷ lệ `4:3` (`1920x1440`, giữ zoom `1x`) để không bị phóng to cắt khung; đổi nhãn tùy chọn thành **Cam góc rộng (0.5x)**.
- **v2.34.2:** Sửa ô chọn giọng đọc (`#select-read-voice`) bị tràn khung trên màn hình rộng 360px (thêm `min-w-0`, `flex-wrap` cho hàng chứa và bổ sung quy tắc `max-w-[235px]` trong `css/style.css`).
- **v2.34.1:** Sửa lỗi thiếu import `detectFiducialCornersPartial` trong `js/app.js` khi tải ảnh/PDF ở mục Tạo mẫu phiếu; giới hạn `sw.js` chỉ xóa cache có tiền tố `omr-pure-` khi kích hoạt bản mới và đồng bộ nhãn phiên bản `v2.34.1`.
- **v2.33.2:** Thêm sẵn 5 kiểu giọng đọc tiếng Việt trong mục Chọn giọng đọc (Nữ chuẩn, Nữ cao nhẹ, Nam trầm ấm, Nam rõ dứt khoát, Đọc chậm rõ từng câu) kèm phát nghe thử ngay khi chọn.
- **v2.33.0:** Thêm nút **Xuất toàn bộ dữ liệu (.txt)** trong hộp thoại Sao lưu/Khôi phục để dễ gửi Zalo sang ĐT/PC mới; thêm **Xuất thống kê (.xlsx)** (4 trang: Tổng quan, So sánh lớp, Phổ điểm, Thống kê câu sai); bổ sung mục **Hướng dẫn trực quan trên Điện thoại** với 3 sơ đồ màn hình điện thoại có mũi tên đỏ đánh số chỉ từng bước.
- **v2.32.0:** Hỗ trợ nhập/xuất tệp `.txt` cho Đáp án (dạng bảng hoặc viết gọn), Danh sách lớp, Bảng điểm và Sao lưu/Khôi phục; thêm nút **Xuất phiếu trả bài (.pdf)** gộp toàn bộ bài đã chấm thành file PDF A4 (1 trang/học sinh) 100% ngoại tuyến.
- **v2.31.0:** Đóng gói sẵn JSZip cục bộ (`vendor/jszip.min.js`) để đọc/xuất Excel, Word, ZIP 100% ngoại tuyến; hỗ trợ đọc file đáp án Excel dạng bảng dài (`Mã đề | Phần | Câu | Ý | Đáp án`); sửa lỗi làm tròn số thập phân Excel (`72,1`, `81,9`) và sửa màu hiển thị nút `Xuất Excel (.xlsx)` trên bảng điểm.
- **v2.30.1:** Căn cuộn khung camera thông minh khi bấm Tiếp tục quét (hoặc bật/xóa bài) để luôn hiện sẵn cả khung camera lẫn nút Chụp & Chấm ngay.
- **v2.30.0:** Thêm tùy chọn Cam góc rộng (4:3 / 0.5x) & nút Đổi ống kính khi máy có nhiều camera sau; đổi thứ tự đọc khi bật đọc câu sai: đọc câu sai → đọc điểm từng phần → đọc tổng điểm ở cuối.
- **v2.29.1:** Sửa lỗi camera bị đóng băng sau khi bấm Xóa bài đang xem (tự mở khóa quét tiếp ngay mà không cần tắt/bật lại camera).
- **v2.29.0:** Bổ sung đầy đủ hình minh họa thao tác trực quan cho cả 4 phần hướng dẫn (cấu hình kỳ thi & thang điểm, thao tác chấm bài & nhập tự luận, thiết kế mẫu phiếu, lọc lớp & xuất bảng điểm Excel).
- **v2.28.1:** Khi bật đọc câu sai, đọc xong các câu sai mới đọc tổng điểm ở cuối.
- **v2.28.0:** Thêm tùy chọn tự bật đèn flash khi khung hình quá tối không thấy bài (chống nhấp nháy và tôn trọng thao tác tắt tay).
- **v2.27.0:** Thêm ô chọn giọng đọc (ưu tiên các giọng tiếng Việt có sẵn trên thiết bị và tự lưu lựa chọn).
- **v2.26.0:** Thêm hình minh họa trực quan (SVG ngoại tuyến) trong mục Hướng dẫn; tách nhịp đọc từng câu kèm khoảng nghỉ tự nhiên để giọng gọn mà vẫn kịp ghi lên bài.
- **v2.25.0:** Thêm ô nhập điểm Tự luận tự cộng vào Tổng điểm; chọn nhanh học sinh chưa chấm theo lớp; xuất thẳng bảng điểm Excel (.xlsx) tách từng lớp 1 trang; thêm nút Nghe thử, tự lưu tùy chọn Camera/Âm báo và giảm tải CPU khi camera chờ phiếu.
- **v2.24.0:** Tự động tắt camera sau 90 giây không quét (hoặc khi ẩn ứng dụng/khóa màn hình) để tránh nóng máy, hao pin.
- **v2.23.1:** Sửa dữ liệu mẫu trong file danh sách xuất ra dùng tên gọn (Nguyễn Văn A, B, C; lớp 10A1, 10A2) và không chèn lại danh sách thật.
- **v2.23.0:** Thêm nút chỉnh tốc độ đọc điểm và câu sai (0.5x – 2.0x, lưu tự động) ngay ở phần chấm bài.
- **v2.22.0:** Đọc danh sách từ mọi trang tính Excel; làm lại file mẫu danh sách; đổi tên mẫu "Lê Anh Xuân" thành "16 câu - 4 Đ/S".
- **v2.21.2:** Cập nhật hướng dẫn trong app.
- **v2.21.1:** Đọc kèm đáp án gọn hơn (VD: "câu 1 A").
- **v2.21.0:** Thêm tùy chọn đọc to câu sai (kèm đáp án đúng nếu muốn).
- **v2.20.0:** Thêm ô **Mã đề đang chấm** dưới phần chọn lớp.
- **v2.19.0:** Thêm mẫu phiếu **Lê Anh Xuân (16 ABCD - 4 Đúng/Sai)**, canh theo khung bảng, không cần ô định vị đen.
- **v2.18.1:** Vòng đánh dấu và nhãn đáp án to hơn; tô đúp/mờ đổi sang tím nét đứt.
- **v2.18.0:** Thêm tùy chọn cỡ chữ và phông chữ (nút Aa).
- **v2.17.0:** Thêm nút Xóa lớp; phát hiện trùng SBD không kể số 0 ở đầu.
- **v2.16.2:** Sửa dòng ghi chú đè lên ô lọc lớp ở Bảng điểm.
- **v2.16.1:** Sửa máy tính mất menu; sửa nút/chữ đè nhau ở đáp án, chọn lớp, màn hình hẹp; sửa đọc CSV làm cụt số thập phân Phần III.
- **v2.16.0:** Thêm xuất file mẫu đáp án 4 mã đề (`.xlsx`, `.docx`, `.csv`); thêm nhập file & xuất file mẫu danh sách học sinh (`.xlsx`, `.docx`, `.csv`); cập nhật hướng dẫn trong app và `README.md`.
- **v2.14.2:** Thêm mẫu phiếu chuẩn **QM 2025 - A4 (12–4–6 / 12–2–4)**; cải tiến bắt 4 góc định vị cho ô tách đôi (`||`) và vùng bóng đổ/viền khung ngoài.
- **v2.14.1:** Hiển thị thêm tổng số ý đúng ở Phần II Đúng/Sai.
- **v2.14.0:** Hỗ trợ nhập file đáp án Word (`.docx`) và tự chuẩn hóa mã đề 4 chữ số.
- **v2.13.0:** Thêm nút tải file đáp án Excel/CSV trực tiếp trên điện thoại.
- **v2.12.0 – v2.12.1:** Chuẩn hóa xuất in PDF/Word/PNG giống phiếu thật cho toàn bộ mẫu có sẵn và nắn thẳng tọa độ lưới.


### Cập nhật v2.16.0
- Bổ sung vòng tròn màu vàng chỉ đáp án đúng và nhãn `ĐA:` ngay phía trên các câu Phần III khi học sinh tô sai hoặc bỏ trống.
- Nâng cấp lõi nhận diện OMR: căn chỉnh lưới ô tròn mịn từng 1px (2 bước thô → mịn) và kết hợp phân tích độ tối lõi xám để đọc tốt hơn bút chì tô mờ, phiếu bị bóng tối mà vẫn chống nhận nhầm vết tẩy.


### Cập nhật v2.16.0
- **Chấm nhiều lớp trong cùng kỳ thi:** Thêm thanh chọn/thêm **Lớp đang chấm** ngay tại tab Chấm điểm; kiểm tra trùng SBD theo từng lớp (`Lớp + SBD`) và hỗ trợ danh sách nhiều lớp trùng SBD không ghi đè nhau.
- **Hỗ trợ bài kiểm tra thường xuyên không SBD:** Thêm ô đổi **Lớp** và nhập/chọn nhanh **Họ và tên** ngay trong khung chi tiết bài chấm; không báo trùng khi trống SBD.
- **Thống kê & xuất theo lớp ở Bảng điểm:** Lọc toàn bộ KPI, biểu đồ phổ điểm, câu sai nhiều, bảng so sánh giữa các lớp, báo cáo nhanh Zalo, xuất Excel (CSV) và xuất gói ảnh trả bài (`.zip`) theo từng lớp riêng biệt.
