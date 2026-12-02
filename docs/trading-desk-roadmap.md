# XAUUSD.TV — ช่องว่างและ roadmap ของ Trading Desk

**Snapshot 2 ธันวาคม 2026 (เวลาไทย) · Rule Version `TD-v2.0`** · [มาตรฐานและที่มา](trading-desk-standard.md)

ฐานที่เทียบคือ `BassSG/XAUUSDreplay` สาขา `main` บน GitHub ที่ตรวจได้เป็น `9955d67` อ่านซอร์สและเอกสารที่ commit นี้ ตารางระบุสิ่งที่พบจากหลักฐานดังกล่าว ไม่ประเมินจาก candidate ที่กำลังพัฒนา ใช้ roadmap นี้นำงาน Trading Desk ต่อจาก [บันทึกและ roadmap ด้าน Replay/Pine](implementation-and-roadmap.md)

P0/P1 ในตารางคือ priority ของ overlay หรือมาตรการ IMP-DEC ในต้นฉบับ ส่วน P1 MVP / P2 / P3 ในหัวข้อถัดไปคือชื่อช่วงส่งมอบจากต้นฉบับ การมีโค้ดให้ใช้บางส่วนยังต้องตรวจเทียบข้อมูลและกติกาของ Desk ก่อนปิดช่องว่าง

## Gap P0/P1 จากหลักฐานใน repo

| Priority · ข้อกำหนด | มีในแอป | ช่องว่างและเกณฑ์รับ |
| --- | --- | --- |
| P0 · IMP-DEC-01 Forecast-to-Outcome Register | [ปุ่มวิเศษ](../src/components/chart-analysis-button.tsx) ส่งแท่ง OHLC ปิดของ TF ที่เลือกสูงสุด 24 แท่งใน JSON พร้อม All Indy/EBW Fibo เฉพาะเมื่อผลพร้อม ภาพ PNG เป็นอีกฟังก์ชัน ใช้ [ตัวตรวจ marker](../src/lib/chart-analysis.ts) กรองแผน ส่วน [Journal](journal-stats-report.md) เก็บสถิติจาก Replay ใน IndexedDB | ยังไม่พบ Register แบบเชื่อม forecast, revision, setup, การตัดสินใจ, execution และ outcome ด้วย Setup ID เดียว เก็บ WAIT/NO-TRADE และหลักฐานแม้ไม่เกิดออเดอร์ เป้า completeness ≥95% ตามรายงาน |
| P0 · Daily SR / AMM / Carry-over | [เครื่องมือวาด](../src/lib/drawing-definitions.ts) มีเส้น กล่องและวัตถุที่ใช้วาดระดับได้ | ยังไม่พบ layer เฉพาะสำหรับ Daily SR ที่มีขอบเขต, AMM R1–R3/PP/S1–S3 และ carry-over ที่คงของเดิมพร้อม source/version/as-of แยกกัน AMM รอสูตรหรือรูปแบบนำเข้า |
| P0 · PDH/PDL/PDC และ Asia/London/NY session range | [Live market](../src/lib/live-market.ts) มีกรอบเวลาโบรกเกอร์และ [Journal](../src/lib/journal-stats.ts) แบ่ง session สำหรับสถิติ | ยังไม่พบ overlay ตามสเปก Desk ที่ยึดเวลา/เขตเวลาและขอบเขตตลาดเดียวกัน ต้องตรวจวันข้ามเที่ยงคืนและ DST รวมถึง source/time ของแต่ละระดับ |
| P0 · BOS/CHOCH/MSS และ OB/Supply–Demand | [All Indy Focus](../src/indicators/all-indy-ebw-focus.pine) มี Supply/Demand, STRUCT และใช้ตรรกะโครงสร้างบางส่วน | แยกความสามารถของสคริปต์จากสัญญาณมาตรฐานที่ตรวจได้ สคริปต์มี Fresh/Tested/Defended และเลิกแสดงโซนที่ invalid บางกรณี ส่วนกติกา Mitigated ประวัติที่ผูก Setup ID และผลเทียบต้นฉบับยังไม่ครบ ต้องยืนยัน swing/close และเทียบผลตามต้นฉบับ |
| P0 · Active Entry/SL/TP1, Wait และ No-Trade zone | [Replay](../src/components/replay-app.tsx) มี draft/SL/TP และ RR สำหรับการจำลอง ปุ่มวิเศษมีเส้น/โซนที่ตรวจมาแสดง | ยังไม่พบ overlay ชุดเดียวที่เชื่อม active scenario กับรายการตัดสินใจและแยก Wait จาก No-Trade ตามกติกา Desk ใช้ TP1 เดียว |
| P1 · IMP-DEC-02 จำกัด scenario | [สคีมาแผน](../src/lib/chart-analysis.ts) มี bias, direction, trigger, invalidation และ WAIT | ยังไม่พบ Primary 1 + Alternative 1 + No-Trade ที่บันทึกร่วมกันและแยก Conditional Reserve เป้า ≥95% ต่อ session |
| P1 · IMP-DEC-03 สามระดับ bias / Regime Shift | [ปุ่มวิเศษ](../src/components/chart-analysis-button.tsx) แสดง bias ของคำตอบ และมีหลักฐานกราฟตามเฟรมที่ส่ง | ยังไม่พบการแสดงและเก็บ Strategic/Tactical/Execution แยกกัน พร้อมประวัติการประเมินใหม่เมื่อ phase เปลี่ยน เป้าบันทึก ≥95% |
| P1 · IMP-DEC-04 Entry QC / Execution Logging | [Replay/Journal](../src/components/replay-app.tsx) มี order จำลอง, lot/risk, SL/TP, P&L และ Export CSV | ยังไม่พบตัวตรวจ Desk ครบเรื่อง M15 setup → M5 closed trigger, structural SL, net RR หลังต้นทุน, ข้อมูล execution จริงและหลักฐานตาม Setup ID แยก NY UI 10, Monthly Review เสนอ 12 และกลุ่มตรวจของแอปตามเวอร์ชัน เป้าฟิลด์ครบ ≥95% วัดพร้อมตัวหารและจำนวนขาด |
| P1 · PWH/PWL, Daily open, FVG, EBW Fibo, HERO/FLOW และ EQH/EQL | มี [Fibo Focus](../src/indicators/ebw-fibo-focus.pine) และตัวเต็มใน [catalog](../src/lib/builtin-indicators.ts) ซึ่งระบุ Hero TF ใน EBW-Fibo 1.9 ส่วน All Indy Focus อ้าง FVG ภายใน และมีเครื่องมือวาด | ต้องเทียบ Fibo multi-TF/cluster/IDM กับ canonical source และยืนยัน HERO/FLOW ยังไม่พบชุด overlay Desk ครบสำหรับ PWH/PWL, Daily open, FVG แยก และ EQH/EQL การเปิดปิดราย TF, lock, extend right, ประวัติและคงระดับเดิมยังต้องตรวจครบต่อ overlay |

## เงื่อนไขร่วมของ MVP และงานต่อจาก MVP

| หัวข้อจากต้นฉบับ | สถานะเทียบแอปและทิศทาง |
| --- | --- |
| **PROPOSED** · Layout และ preset | [เลย์เอาต์ปัจจุบัน](../src/lib/live-layouts.ts) มี single และกริด 6 TF ใน Live/Inline Replay ยังไม่พบ grid หลัก H4/H1/M15/M5 แบบ 2×2 และ W1 ใน [รายการ TF หลัก](../src/lib/live-market.ts) เป้าหมายมี Morning (D1·H4·H1·M15), Active (H4·H1·M15·M5), Execution (M15·M5), Weekly (W1·D1·H4·H1) ใช้ W1 ต้นสัปดาห์ D1 ต้นวัน M1 สำหรับจังหวะ |
| **CONFIRMED** · ค่าพารามิเตอร์ Desk | [อินดิเคเตอร์ Live มาตรฐานแอป](../src/lib/live-indicators.ts) มี EMA20/50, RSI14 พร้อมเส้น 30/70 และ Stochastic 14 ที่ใช้ smoothing 3/3 ยังไม่ตรงชุด EMA50/100/200, RSI 30/50/70 และ Stoch 9,3,3 ที่ต้องทดสอบด้วยข้อมูลเดียวกัน |
| แผงข้อมูล · ข้อกำหนดแอป | ยังไม่พบ DXY chart H4/H1/M15/M5 ที่ให้ CONFIRM/NEUTRAL/CONFLICT ต่อแผน, economic calendar ตาม scheduled/actual/forecast/previous, SPDR daily holdings/net flow/WoW/MTD/buy-sell days/phase/date หรือ yield/FedWatch snapshot ครบ ใช้ลำดับ XAU structure → DXY filter → ปฏิทินสำหรับความเสี่ยง → SPDR bias กลาง → yields/FedWatch ประกอบ |
| RR และ export · ข้อกำหนดแอป | มี Replay order draft/CSV Journal, Live Long/Short drawing ตั้ง Entry/SL/TP และ gross RR, [Forward Test](../src/lib/forward-test.ts) แบบจำลอง และ [PNG กราฟ](../src/components/live-workspace.tsx) ช่องว่างคือ Net RR ตามต้นทุน, sizing ตาม risk บัญชี และ export หลักฐานที่ผูก Setup ID |
| Alert · ข้อกำหนดแอป | [Alert ปัจจุบัน](../src/lib/price-alerts.ts) ใช้ราคา cross/up/down และ drawing-based rules ขยายเฉพาะเหตุที่เปลี่ยนการตัดสินใจตาม [เกณฑ์ด้านล่าง](#alert-และข้อมูลสำหรับ-audit) |
| แหล่งข้อมูล · VERIFY | Live ตรวจ source ของ Eightcap MT5, Bid และ freshness [ใน parser](../src/lib/live-market.ts) Replay ใช้ข้อมูลราคาและต้นทุนจำลอง ยังไม่ยืนยันว่า feed, symbol/contract, timezone, ราคา ณ trigger/fill/exit และต้นทุนตรงกับบัญชีที่ส่งออเดอร์ |

### Alert และข้อมูลสำหรับ audit

- Alert ตามต้นฉบับ · Critical: daily max loss, invalidation, ข่าวเตือน 30/15/5 นาที, feed หยุด · High: M15 ยืนยัน, M5 trigger ปิด, net reward:risk ต่ำกว่า 1.1:1, DXY conflict · Medium: ใกล้/เข้าโซน, H1 structure, ATR/RVOL regime, break session high/low ใช้ dedup, cooldown, once-per-bar-close, scenario ID และ expiry
- Data ขั้นต่ำ · XAU M1 เป็นฐานสร้าง TF, tick volume, source, timestamp, สถานะข้อมูลขาด และ spread ณ trigger/fill/exit · DXY ≥M5, SPDR daily, calendar เทียบตัวเลข, bond yield snapshot เก็บเวลา UTC และแสดง ICT แยกเวลาเหตุการณ์ออกจากเวลาที่ระบบรับ
- Record รายวัน · Daily SR/AMM ต้นฉบับ, SPDR snapshot วันละครั้ง, calendar, บันทึก Asia/London/NY และ session comparison, carry-over เมื่อเปลี่ยน, forecast/scenario, Entry QC, WAIT/NO-TRADE, actual trade และทบทวนสิ้นวัน
- **PROPOSED** · โครงเก็บข้อมูลเริ่มจาก market bars/ticks/source, indicator/level และ session/macro/event snapshots, forecast/scenario/setup/Entry QC/decision, trade/outcome, error/audit, chart/alert เก็บ rule version ไว้กับหลักฐานเดิม ชื่อตารางและชนิด storage เป็นรายละเอียดที่จะต้องทวนก่อนใช้จริง

## Roadmap และสามงานถัดไป · PROPOSED สำหรับการลงมือ

| ลำดับ | งานส่งมอบและเกณฑ์ผ่าน |
| --- | --- |
| **1 · P1 MVP เริ่มพร้อมกันในวันแรก** | **Chart Engine + Forecast-to-Outcome Register** เปิดสองสายคู่ขนาน ผูก snapshot จากกราฟและปุ่มวิเศษเข้ากับ Setup ID, source, UTC/ICT, rule version, forecast/decision เดิมและ revision เพิ่ม เก็บ WAIT/NO-TRADE โดยไม่มีออเดอร์ พร้อมเวลา cutoff, snapshot ID/hash, model ID, prompt/schema/rule version และผลตรวจแยกจากข้อความ AI ทวน Asia/London/NY และทดสอบ reload/export/revise แยก simulation จาก execution จริง |
| **2 · P1 MVP กราฟและข้อมูลประกอบ** | ปรับ preset หลาย TF และชุด EMA/RSI/Stoch ที่ยืนยันแล้ว วาง Daily SR, AMM แบบแยกแหล่ง, session range และ DXY chart/ตัวกรอง ทดสอบสเปก feed และ import ด้วยข้อมูลที่ได้รับอนุญาต แสดงความสดและที่มาของ DXY/SPDR/ข่าวและต้นทุน/Risk ที่รายงานใช้ ส่วนที่รอสูตรใช้โครงบันทึกข้อมูลที่มาได้ คงป้าย VERIFY |
| **3 · P1 MVP Entry QC และกระบวนการตัดสินใจ** | จาก record เดียวกัน แสดง 3 ระดับ bias, Primary/Alternative/No-Trade, M15 setup + M5 close เก็บ structural SL, TP1, net RR, risk และต้นทุน ส่ง renderer ครบ 20 ส่วนตาม Baseline ทดสอบ M5 ยังไม่ปิด, WAIT/NO-TRADE, RR ผ่านแต่ Execution รอ, RR ต่ำกว่า/เท่ากับ 1.1 และข้อมูล stale/missing |
| **P2 ต่อยอด** | Structure engine, EBW Fibo, HERO/FLOW, ATR/RVOL, SPDR, calendar, smart alerts และ session comparison โดยใช้ผล VERIFY และ golden fixtures เดินพร้อม IMP-DEC-05 ตาม priority P2 จากต้นฉบับ |
| **P3 ต่อยอด** | Weekly/Monthly audit dashboard, ระบบ audit ที่โยง Replay, expectancy และ backtest engine เต็มรูปแบบ ใช้ Replay และ Journal ที่มีอยู่เป็นฐาน รายงานผลการเทรดตามหลักฐานที่ครบเท่านั้น |

## เกณฑ์ตรวจรับ MVP

| สิ่งที่ทดสอบ | ผลที่ต้องเห็น |
| --- | --- |
| รายงาน Asia/London/NY | 20 ส่วนตามลำดับ มี dashboard, กราฟเปรียบเทียบ session, แถบ Momentum/Volatility, Price Map, Gross/Net RR, เครื่องคิด RR, Scenario Monitor และ Checklist ที่โต้ตอบได้ ทดสอบ desktop และ 390 px โดยเทียบ [มาตรฐานรายงาน](trading-desk-standard.md#2-รายงานและการตัดสินใจ--confirmed) |
| ปุ่มวิเศษก่อนและหลัง indicator พร้อม | ทดสอบแท่ง M15 ปิดชุดเดียวกันทั้งหลังสลับ TF กับเมื่อ All Indy/EBW Fibo พร้อม แสดง TF, แหล่งที่ส่งจริง และ ready/pending/missing กรณีที่มีเฉพาะแท่งราคาให้ระบุชัด |
| RR และ Execution | 1.10 พอดีผ่านเฉพาะ RR เมื่อเงื่อนไข RR ครบ กรณีต่ำกว่าไม่ผ่าน คิด spread ครั้งเดียว ขาด risk หรือ M5 ยังไม่ปิดต้องไม่มีผลอนุมัติ Execution บันทึกเหตุผลพร้อมเวลาและหลักฐาน |
| Register และ Audit | forecast เดิมยังตรวจได้หลัง revise/reload/export เก็บ forecast → decision → trigger → fill → outcome แยกเหตุการณ์ ทดสอบกรณี no-trigger, แตะ TP โดยไม่มี fill และข้อมูลหลัง cutoff Audit ราย Session/วัน/สัปดาห์/เดือนเริ่มได้ตั้งแต่ MVP โดยแยก Replay และผลบัญชีจริง |
| การเทียบโมเดล | ใช้ snapshot/input hash เดียวกัน พร้อม as-of, รุ่นโมเดลจริง, prompt/schema/rule version และผล validation แยกแหล่ง/ข้อมูลขาด หากชุดข้อมูลต่างกันให้รายงานข้อจำกัด |
| ขอบเขตข้อมูล | GitHub สาธารณะใช้กรณีจำลองหรือข้อมูลที่เผยแพร่ได้ เก็บ snapshots ส่วนตัว ต้นฉบับส่วนตัว และรายการบัญชีในพื้นที่ที่ผู้ใช้ควบคุม เทสต์และ build ผ่านก่อนเผยแพร่โค้ด |

## รายการ VERIFY ก่อนเขียนโค้ด

| ต้องได้จากเจ้าของระบบหรือเจ้าของแหล่ง | สิ่งที่ต้องเทียบก่อนใช้ |
| --- | --- |
| All Indy source/params ฉบับ Desk **v1.4.19** และชุด inputs จริง | [Focus ที่พบใน repo](../src/indicators/all-indy-ebw-focus.pine) ระบุ **1.4.35** ส่วน catalog มี V10.4.4 เทียบเวอร์ชันและ OHLC/TF/inputs เดียวกันกับตัวที่ Desk ใช้ก่อนอ้างว่าเท่ากัน |
| EBW External Analyst **v1.10.22**, EBW Fibo และตัวอย่างผลต้นฉบับ | ยืนยันว่าเป็นชื่อ/รุ่นใดในแอป สูตร Swing/IDM/Matrix/Cluster และ inputs; [Fibo Focus](../src/indicators/ebw-fibo-focus.pine) ระบุ 1.10.32 จึงต้องเทียบผลกับรุ่นที่กำหนด |
| HERO/FLOW ต้นฉบับและพารามิเตอร์ | นิยาม สูตร แหล่งข้อมูล TF และตัวอย่างผลที่เจ้าของยืนยัน หาคำในสคริปต์อย่างเดียวไม่พอรับรอง parity |
| ATR / RVOL | ATR ต้องมี TF หน่วยราคาและ threshold ต่อ profile; RVOL ต้องมี lookback, volume source และ threshold รวมการนับค่าตรงขอบ ใช้ค่าจากหัวข้อ PROPOSED เพื่อทดลองแบบมีป้ายเท่านั้น |
| Market Structure | ต้นฉบับ swing length, กติกายืนยัน BOS/CHOCH/MSS และกรณีตัวอย่างที่แท่งยังไม่ปิด/ปิดแล้ว |
| AMM และ Daily SR | สูตร AMM หรือ schema สำหรับ manual import พร้อมตัวอย่างจริง ขอบเขตเวลาและ version; ขอชุด Daily SR/AMM ต้นฉบับของวันเดียวกันสำหรับเทียบ |
| Market feed และ execution evidence | ยืนยัน broker/account feed, symbol, price basis, contract, เวลา/DST, spread/commission/slippage และตัวอย่างหลักฐานที่ลบข้อมูลส่วนตัวแล้ว ยืนยันแหล่งและสิทธิ์ใช้ DXY/SPDR/calendar/yields ก่อนผูก production |
| รายงานและคำเรียกข้อเสนอ | ยึด TP1 เดียวตาม Baseline ล่าสุด ส่วนการจับคู่ฟอร์ม 10/12 ช่อง, reason codes, layout และ schema ต้องยืนยันก่อนยกระดับ PROPOSED |

เกณฑ์ทบทวนหลังได้ข้อมูลคือเปรียบเทียบต้นฉบับกับแอปด้วยเวอร์ชัน, เวลา, OHLC และ inputs ชุดเดียวกัน แล้วบันทึกผลและ missing count โดยใช้บัญชีทดสอบหรือหลักฐานย้อนหลังที่ได้รับอนุญาต
