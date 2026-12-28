# ตัวช่วย Codex ของ XAUUSD.TV (รุ่น 0.6.5 · ชุดสะอาดสำหรับ VPS)

โปรแกรมตัวช่วยฝั่ง VPS ที่ให้ปุ่มวิเศษ (แผนทองทั้งรุ่นเดิมและ H4 สองแผนคู่ โซน และ Replay) ถาม Codex ผ่าน `codex app-server` ด้วยบัญชี ChatGPT OAuth ที่ตั้งล็อกไว้เท่านั้น และตรวจหลักฐานเชิงบวกของโมเดล `gpt-6.2-sol` + ระดับคิด `high` ผูกกับคำขอนั้นทุกครั้งก่อนแสดงผล จุดเข้า SL และ TP มาจากกฎของระบบ

- ฟังเฉพาะ `127.0.0.1` พอร์ตว่างตัวแรกใน 47831-47840 (อ่านพอร์ตจริงจาก `data\config.json` ก่อนตั้ง Tailscale Serve) ไม่แตะพอร์ต 8443 และ 10000
- ไม่มีไฟล์ข้อมูลบัญชี ข้อมูลล็อกอิน คีย์ หรือ token ในชุด ZIP นี้
- แยกการจับคู่/เพิกถอนอุปกรณ์ด้วยคีย์ ECDSA P-256 (`data\devices.json` เก็บเฉพาะ public key และแฮช SHA-256 ของรหัสจับคู่) ออกจากล็อกอิน ChatGPT OAuth
- ทุกรายการถามมีรหัสคำขอที่ไม่ใช่ข้อมูลลับ (`XAU-XXXXXXXX`) ตรงกันระหว่างหน้าเว็บและ `data\helper.log`

## คำสั่งหลักสำหรับ EBot (PowerShell 5.1 ใต้บัญชี Windows เดียวกับที่ล็อกอิน Codex)

| ขั้น | คำสั่ง |
|---|---|
| 1. ตรวจเครื่อง (อ่านอย่างเดียว) | `powershell -ExecutionPolicy Bypass -File scripts\check.ps1` |
| 2. ติดตั้ง | `powershell -ExecutionPolicy Bypass -File scripts\install.ps1` |
| 3. ตั้งบัญชีและ Tailscale (ทำฝั่ง VPS เท่านั้น) | `powershell -ExecutionPolicy Bypass -File scripts\configure-vps.ps1 -Account "<บัญชี>" -TailscaleHost "<machine.tailnet.ts.net:port>" -TailscaleOwner "<owner>"` |
| 4. อ่านพอร์ตจริงที่ติดตั้งก่อนตั้ง Serve | `(Get-Content C:\XAUUSD.TV\codex-helper\data\config.json \| ConvertFrom-Json).port` |
| 5. เริ่มแบบ Codex | `powershell -ExecutionPolicy Bypass -File scripts\start.ps1 -Mode codex` |
| 6. ตรวจสุขภาพ (ไม่พิมพ์อีเมล) | `powershell -ExecutionPolicy Bypass -File scripts\health.ps1` |
| 7. ทวนรุ่น/ค่าตั้งต้น/OAuth/บัญชี/Tailscale ครบทุกข้อ | `powershell -ExecutionPolicy Bypass -File scripts\verify-vps.ps1` |
| 8. สร้างรหัสจับคู่มือถือ (ครั้งเดียว 10 นาที · ห้ามส่งในแชตสาธารณะ) | `powershell -ExecutionPolicy Bypass -File scripts\pair-device.ps1 -Label "Mobile"` |
| 9. ดูรายการ / เพิกถอนสิทธิ์อุปกรณ์ | `scripts\list-devices.ps1` / `scripts\revoke-device.ps1 -DeviceId dev_xxxxxxxx` (หรือ `-All`) |
| 10. หยุด / ย้อนกลับ | `scripts\stop.ps1` และ `scripts\uninstall.ps1` |

คู่มือฉบับเต็ม `EBOT-VPS-MANUAL-0.6.1.md` รวมอัปเกรดจาก 0.5.0, สำรอง/ย้อนกลับ, ค่ารันไทม์แบบเก็บใน data และแปลผล health
