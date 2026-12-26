import {useEffect, useState} from 'react';
import {guardBack} from '../lib/back-guard';

export default function BackNotice() {
  const [visible, setVisible] = useState(false);
  useEffect(() => matchMedia('(pointer: coarse)').matches ? guardBack(window, setVisible) : undefined, []);
  return visible && <p className="back-notice" role="status">ปัดกลับอีกครั้งเพื่อออกจากแอป</p>;
}
