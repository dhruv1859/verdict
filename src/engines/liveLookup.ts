export interface LiveDrugIdentity {
  source: 'OpenFDA NDC' | 'NLM RxNorm';
  brandName: string;
  genericName: string;
  dosageForm?: string;
  strength?: string;
  manufacturer?: string;
  ndc?: string;
}

export interface LiveRecallRecord {
  recallNumber: string;
  status: string;
  classification: string;
  recallingFirm: string;
  recallInitiationDate: string;
  productDescription: string;
  reasonForRecall: string;
  codeInfo: string;
}

export interface LiveLookupResult {
  online: boolean;
  queriedAt: string;
  drugIdentity: LiveDrugIdentity | null;
  recalls: LiveRecallRecord[];
  querySummary: string;
  error?: string;
}

export function upcToProductNdcCandidates(upcOrDigits: string): string[] {
  const digits = upcOrDigits.replace(/\D/g, '');
  let body10 = '';
  if (digits.length === 12 && digits.startsWith('3')) {
    body10 = digits.slice(1, 11);
  } else if (digits.length === 10) {
    body10 = digits;
  } else if (digits.length === 11) {
    body10 = digits.slice(0, 10);
  }
  if (body10.length !== 10) return [];
  return [
    `${body10.slice(0, 5)}-${body10.slice(5, 8)}`,
    `${body10.slice(0, 5)}-${body10.slice(5, 9)}`,
    `${body10.slice(0, 4)}-${body10.slice(4, 8)}`,
  ];
}

export function normalizeNdcToProductNdc(ndcRaw: string): string | null {
  const parts = ndcRaw.trim().split(/[-–]/);
  if (parts.length >= 2) {
    return `${parts[0]}-${parts[1]}`;
  }
  return null;
}

function stripDosageNoise(raw: string): string {
  return raw
    .replace(/\b(capsules?|tablets?|usp|ip|bp|rx\s*only|syrup|oral|susp(?:ension)?|injection)\b/gi, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b/gi, ' ')
    .replace(/[^a-zA-Z0-9\s\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function lookupLiveDrugAndRecalls(params: {
  ndc?: string | null;
  barcode?: string | null;
  productName?: string | null;
  batch?: string | null;
}): Promise<LiveLookupResult> {
  const queriedAt = new Date().toISOString();
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      online: false,
      queriedAt,
      drugIdentity: null,
      recalls: [],
      querySummary: 'Offline — live online check skipped; using local recall list.',
    };
  }

  let drugIdentity: LiveDrugIdentity | null = null;
  const recalls: LiveRecallRecord[] = [];
  const queryParts: string[] = [];

  try {
    // 1. Identify drug from NDC or UPC-A barcode via OpenFDA Drug NDC API
    const ndcCandidates: string[] = [];
    if (params.ndc) {
      const p = normalizeNdcToProductNdc(params.ndc);
      if (p) ndcCandidates.push(p);
    }
    if (params.barcode) {
      ndcCandidates.push(...upcToProductNdcCandidates(params.barcode));
    }

    for (const prodNdc of ndcCandidates) {
      queryParts.push(`NDC ${prodNdc}`);
      const res = await fetch(
        `https://api.fda.gov/drug/ndc.json?search=product_ndc:"${encodeURIComponent(prodNdc)}"&limit=1`
      );
      if (res.ok) {
        const data = (await res.json()) as {
          results?: Array<{
            brand_name?: string;
            generic_name?: string;
            dosage_form?: string;
            labeler_name?: string;
            product_ndc?: string;
            active_ingredients?: Array<{ name?: string; strength?: string }>;
          }>;
        };
        const hit = data.results?.[0];
        if (hit) {
          drugIdentity = {
            source: 'OpenFDA NDC',
            brandName: hit.brand_name ?? hit.generic_name ?? '',
            genericName: hit.generic_name ?? '',
            dosageForm: hit.dosage_form,
            strength: hit.active_ingredients?.map((a) => `${a.name ?? ''} ${a.strength ?? ''}`).join(', '),
            manufacturer: hit.labeler_name,
            ndc: hit.product_ndc,
          };
          break;
        }
      }
    }

    // 2. Fallback product identification via NLM RxNorm ONLY if we have a real >= 4-letter drug word
    const cleanDrugTerm = stripDosageNoise(params.productName ?? '');
    const primaryDrugWord = cleanDrugTerm.split(/\s+/).find((w) => w.length >= 4) ?? '';

    if (!drugIdentity && primaryDrugWord) {
      queryParts.push(`RxNorm "${cleanDrugTerm}"`);
      const rxRes = await fetch(
        `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encodeURIComponent(cleanDrugTerm)}&maxEntries=1`
      );
      if (rxRes.ok) {
        const rxData = (await rxRes.json()) as {
          approximateGroup?: { candidate?: Array<{ name?: string; score?: string }> };
        };
        const cand = rxData.approximateGroup?.candidate?.[0];
        const score = Number(cand?.score ?? 0);
        const candLower = (cand?.name ?? '').toLowerCase();
        const wordPrefix = primaryDrugWord.slice(0, 4).toLowerCase();
        // Guard against nonsensical fuzzy matches like "ol" -> "G-ol"
        if (cand?.name && score >= 15 && candLower.includes(wordPrefix)) {
          drugIdentity = {
            source: 'NLM RxNorm',
            brandName: params.productName?.trim() || cand.name,
            genericName: cand.name,
          };
        }
      }
    }

    // 3. Query OpenFDA Drug Enforcement Recalls
    const recallQueries: string[] = [];
    const batchTrim = params.batch?.trim();
    if (batchTrim && batchTrim.length >= 4 && !/^JEK_/i.test(batchTrim)) {
      recallQueries.push(`code_info:"${batchTrim}"`);
    }
    if (drugIdentity?.ndc) {
      recallQueries.push(`openfda.product_ndc:"${drugIdentity.ndc}"`);
    } else if (primaryDrugWord) {
      // Map Paracetamol -> Acetaminophen for US OpenFDA enforcement records
      const fdaTerm = /^paracet/i.test(primaryDrugWord) ? 'acetaminophen' : primaryDrugWord;
      recallQueries.push(`product_description:"${fdaTerm}"`);
    }

    if (recallQueries.length > 0) {
      const q = recallQueries[0];
      queryParts.push(`Recalls(${q})`);
      const encRes = await fetch(
        `https://api.fda.gov/drug/enforcement.json?search=${encodeURIComponent(q)}&limit=5`
      );
      if (encRes.ok) {
        const encData = (await encRes.json()) as {
          results?: Array<{
            recall_number?: string;
            status?: string;
            classification?: string;
            recalling_firm?: string;
            recall_initiation_date?: string;
            product_description?: string;
            reason_for_recall?: string;
            code_info?: string;
          }>;
        };
        for (const r of encData.results ?? []) {
          recalls.push({
            recallNumber: r.recall_number ?? 'N/A',
            status: r.status ?? 'Unknown',
            classification: r.classification ?? '',
            recallingFirm: r.recalling_firm ?? '',
            recallInitiationDate: r.recall_initiation_date ?? '',
            productDescription: r.product_description ?? '',
            reasonForRecall: r.reason_for_recall ?? '',
            codeInfo: r.code_info ?? '',
          });
        }
      }
    }

    return {
      online: true,
      queriedAt,
      drugIdentity,
      recalls,
      querySummary: queryParts.length ? `Checked ${queryParts.join(' · ')}` : 'Need a clear medicine name, NDC, or batch for live lookup',
    };
  } catch {
    return {
      online: true,
      queriedAt,
      drugIdentity,
      recalls,
      querySummary: 'Live API lookup unreachable — relying on local offline recall database.',
      error: 'Live lookup failed or blocked.',
    };
  }
}
