import React from 'react';
import { getStatus, isOverdue } from '../../utils/api';

export default function StatusBadge({ chore }) {
  const st = getStatus(chore.status, isOverdue(chore));
  return (
    <span className={`badge ${st.badge}`}>
      {st.icon} {st.label}
    </span>
  );
}
