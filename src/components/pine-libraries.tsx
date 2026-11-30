import {useSyncExternalStore, useRef, useState} from 'react';
import {BookOpen, FileUp, Plus, Trash2} from 'lucide-react';
import {addPineLibrary, getPineLibraries, isLibraryPath, removePineLibrary, subscribePineLibraries} from '../lib/pine-libraries';

// Lets the user attach a library source they own to the exact import path their
// script writes, so `import User/Lib/1` keeps that name and version.
export default function PineLibraries({disabled = false}: {disabled?: boolean}) {
  const libraries = useSyncExternalStore(subscribePineLibraries, getPineLibraries, getPineLibraries);
  const [path, setPath] = useState('');
  const [source, setSource] = useState('');
  const [issue, setIssue] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const entries = Object.entries(libraries);

  async function openFile(file: File) {
    try {
      if (file.size > 1000000) throw Error('ไฟล์ใหญ่เกิน 1 MB');
      const text = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
      if (text.length > 250000) throw Error('ซอร์สยาวเกิน 250,000 ตัวอักษร');
      setSource(text);
      setIssue('');
    } catch (e) {
      setIssue(e instanceof Error ? e.message : 'อ่านไฟล์ไม่ได้ กรุณาเลือกไฟล์ข้อความ UTF-8');
    }
  }

  function add() {
    try {
      addPineLibrary(path, source);
      setPath('');
      setSource('');
      setIssue('');
    } catch (e) {
      setIssue(e instanceof Error ? e.message : 'เพิ่มไลบรารีไม่สำเร็จ');
    }
  }

  return <div className="pine-libraries" aria-label="ไลบรารีที่เพิ่มเอง">
    <p className="help"><BookOpen size={14}/> ไลบรารีที่นำเข้าด้วยตัวเอง — ระบุพาธตามที่สคริปต์ import เช่น <code>MyName/MyLib/1</code> ระบบไม่โหลด URL ให้อัตโนมัติ</p>
    {entries.length > 0 && <ul className="pine-library-list">
      {entries.map(([key, value]) => <li key={key}>
        <span className="pine-library-path">{key}</span>
        <small>{value.length.toLocaleString()} chars</small>
        <button className="live-icon" disabled={disabled} aria-label={'ลบไลบรารี ' + key} title="ลบไลบรารี"
          onClick={() => { removePineLibrary(key); setIssue(''); }}><Trash2 size={15}/></button>
      </li>)}
    </ul>}
    <div className="pine-library-add">
      <input aria-label="พาธไลบรารี" placeholder="MyName/MyLib/1" value={path} disabled={disabled}
        onChange={e => { setPath(e.target.value); setIssue(''); }}/>
      <textarea aria-label="ซอร์สไลบรารี" placeholder={'//@version=6\nlibrary("MyLib")\nexport float twice(float x) =>\n    x * 2'} value={source} disabled={disabled} spellCheck={false}
        onChange={e => { setSource(e.target.value); setIssue(''); }}/>
      <button disabled={disabled || !path.trim() || !source.trim()} onClick={add}><Plus size={15}/>เพิ่ม</button>
      <button disabled={disabled} onClick={() => fileInput.current?.click()}><FileUp size={15}/>เปิดไฟล์ .pine</button>
      <input type="file" hidden ref={fileInput} aria-label="ไฟล์ไลบรารี Pine" accept=".pine,.txt,text/plain"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void openFile(f); }}/>
    </div>
    {path && !isLibraryPath(path.trim()) && <p className="help">พาธต้องเป็น user/library/version เช่น MyName/MyLib/1</p>}
    {issue && <p role="alert" className="chart-error">{issue}</p>}
  </div>;
}
