# ตัวช่วย Codex ของ XAUUSD.TV (รุ่น 0.2.0)

โปรแกรมเล็กที่ให้ปุ่มวิเศษถาม Codex ด้วยบัญชี ChatGPT ของพี่เบส โมเดล `gpt-6-luna` Codex อธิบายและเตือนความเสี่ยงเท่านั้น จุดเข้า SL และ TP มาจากกฎของระบบ

- ฟังเฉพาะ `127.0.0.1` พอร์ตว่างตัวแรกใน 47831-47840 ไม่ใช้ 8443 กับ 10000 ซึ่งเป็นของระบบราคา
- มี Node ของตัวเอง ไม่ยุ่งกับ Node, PATH, firewall หรือ service เดิม และไม่ตั้งให้เปิดเอง
- ไม่ใช้ API key และไม่อ่านไฟล์ล็อกอินของ Codex

## คอมของพี่เบส (ดับเบิลคลิก)

1. ต้องมีโปรแกรม Codex ที่ล็อกอินด้วย ChatGPT แล้ว (`codex login status` ขึ้น Logged in using ChatGPT)
   ล็อกให้ใช้บัญชีเดียวได้ด้วยไฟล์ `account.txt` ข้าง `open-helper.cmd` (อีเมลเต็ม หรือส่วนหน้า @) หรือ `install.ps1 -Account` ถ้า Codex สลับเป็นบัญชีอื่น ตัวช่วยจะไม่ถาม
2. แตกไฟล์ zip แล้วดับเบิลคลิก `open-helper.cmd` ครั้งแรกจะติดตั้งให้ (ดาวน์โหลด Node จาก nodejs.org) แล้วเปิดหน้าตัวช่วย
3. เปิดเว็บ XAUUSD.TV กดปุ่มวิเศษ ถ้า Chrome/Edge ถามสิทธิ์เข้าถึงเครื่องนี้ ให้กดอนุญาต

รีสตาร์ตเครื่องแล้วดับเบิลคลิก `open-helper.cmd` อีกครั้ง หยุดด้วย `scripts\stop.ps1`

## คำสั่งทีละขั้น (PowerShell ในโฟลเดอร์ที่แตก บัญชี Windows เดียวกันทุกขั้น)

| ขั้น | คำสั่ง |
|---|---|
| 1. ตรวจเครื่อง (อ่านอย่างเดียว) | `powershell -ExecutionPolicy Bypass -File scripts\check.ps1` |
| 2. ติดตั้ง | `powershell -ExecutionPolicy Bypass -File scripts\install.ps1` |
| 3. เริ่มแบบ Codex | `powershell -ExecutionPolicy Bypass -File scripts\start.ps1 -Mode codex` |
| 4. ตรวจว่าทำงาน | `powershell -ExecutionPolicy Bypass -File scripts\health.ps1` |
| 5. หยุด | `powershell -ExecutionPolicy Bypass -File scripts\stop.ps1` |
| ถอนออก | `powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1` |

โหมด `mock` (ค่าเริ่มต้นหลังติดตั้ง) ไม่ต่อ AI ใช้ทดสอบเท่านั้น โหมด `live` เป็นการล็อกอินของตัวช่วยเองแบบรุ่นเดิม

## VPS: ทางเข้าส่วนตัวผ่าน Tailscale (สำหรับ EBot, ปิดไว้จนกว่าจะตั้ง)

ยังไม่ได้ทดสอบบน VPS และเว็บรุ่นนี้ยังมองหาตัวช่วยในเครื่องเดียวกันเท่านั้น (เปิดจากมือถือยังใช้ปุ่มกับ VPS ไม่ได้)

1. ติดตั้ง Codex บน VPS และให้พี่เบสล็อกอิน ChatGPT เอง แล้วเริ่มตัวช่วยโหมด `codex`
2. หยุดตัวช่วย แก้ `data\config.json`: `"tailscale": {"host": "<ชื่อเครื่อง>.<tailnet>.ts.net[:พอร์ต]", "owner": "<บัญชี Tailscale ของพี่เบส>"}` ค่าใดว่าง = ปฏิเสธทุกคำขอที่มาทางนี้
3. ให้พี่เบสอนุมัติก่อน แล้วใช้ Tailscale **Serve** ชี้มาที่ `http://127.0.0.1:<พอร์ตตัวช่วย>` บนพอร์ต HTTPS ที่ว่าง (ห้าม 8443 และ 10000) **ห้ามใช้ Funnel**
4. ทดสอบ: `https://<host>/api/codex/status` จากเครื่องของเจ้าของต้องได้คำตอบ บัญชีอื่นต้องได้ 403 ต้องตรวจด้วยว่าตัวช่วยได้รับค่า Host อะไร ถ้าได้ `forbidden_host` ให้แจ้งกลับ

ตัวช่วยตรวจ header `Tailscale-User-Login` ที่ Serve ใส่ให้ (Serve ลบค่าปลอมจากภายนอก ส่วน Funnel ไม่มี header นี้) การล็อกอิน ออก และเปลี่ยนโมเดลทำผ่านทางนี้ไม่ได้

## ควรรู้

- ถามได้ทีละคำถาม ไม่เกิน 30 ครั้งต่อชั่วโมง คำถามหนึ่งรอไม่เกิน 90 วินาที
- เครื่องไม่มีเน็ต: วาง `node.exe` รุ่นที่ระบุใน `scripts\kit.json` แล้วรัน `install.ps1 -NodeExe <ที่อยู่ไฟล์>`
- มีปัญหา ดู `data\helper.log` (ไม่มีรหัสหรือ token ในไฟล์นี้)
