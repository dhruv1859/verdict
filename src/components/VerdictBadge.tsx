import React from 'react';
import { AlertTriangle, GitBranch, Info, ShieldAlert } from 'lucide-react';
import { VerdictType } from '../engines/types';

export const VerdictBadge: React.FC<{ verdict: VerdictType }> = ({ verdict }) => {
  if (verdict === 'MATCH') {
    return (
      <span className="verdict-pill verdict-match">
        <ShieldAlert size={13} aria-hidden="true" />
        MATCH · PULL STOCK
      </span>
    );
  }
  if (verdict === 'NEAR MATCH') {
    return (
      <span className="verdict-pill verdict-near">
        <AlertTriangle size={13} aria-hidden="true" />
        NEAR MATCH · CHECK STRIP
      </span>
    );
  }
  return (
    <span className="verdict-pill verdict-unlisted">
      <Info size={13} aria-hidden="true" />
      NOT LISTED · VERIFY SEAL
    </span>
  );
};

export const SisterAdvisoryBadge: React.FC = () => (
  <span className="verdict-pill verdict-sister">
    <GitBranch size={13} aria-hidden="true" />
    SISTER-BATCH ADVISORY
  </span>
);
