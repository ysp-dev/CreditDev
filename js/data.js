// ── 서버 API + localStorage 저장/불러오기 ────────────────────────
function apiUrl() { return `/api/projects/${AppState.currentYear}`; }

function _versionHeader() {
    return AppState.dataVersion ? { 'If-Match': AppState.dataVersion } : {};
}

function _normalizeProjectList(projects) {
    return (Array.isArray(projects) ? projects : [])
        .filter(p => p && typeof p === 'object')
        .map((p, idx) => {
            const id = Number.isFinite(Number(p.id)) ? Number(p.id) : Date.now() + idx + Math.random();
            const phaseDetails = Array.isArray(p.phaseDetails) ? p.phaseDetails
                .filter(pd => pd && typeof pd === 'object')
                .map(pd => ({
                    name: String(pd.name || ''),
                    start: String(pd.start || ''),
                    end: String(pd.end || ''),
                    color: String(pd.color || ''),
                    desc: String(pd.desc || '')
                })) : [];
            return {
                ...p,
                id,
                name: String(p.name || ''),
                team: String(p.team || ''),
                part: String(p.part || ''),
                pm: String(p.pm || ''),
                clientDept: String(p.clientDept || ''),
                open: String(p.open || ''),
                phaseDetails,
                tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
                deps: Array.isArray(p.deps) ? p.deps.map(Number).filter(Number.isFinite) : [],
                rev: Number.isInteger(p.rev) ? p.rev : 0
            };
        });
}

// ── 프로젝트별 버전(rev) 관리 ───────────────────────────
// _serverBase: 마지막으로 서버에서 받은 상태 (id → { rev, canon })
// 저장 시 이것과 달라진 프로젝트만, 받았던 rev와 함께 보낸다 → 서버가 프로젝트 단위로 충돌 검사.
const _serverBase = new Map();
// 내가 마지막으로 저장한 rev (id → rev, 삭제는 'deleted') — 실행 취소 시 남의 수정을 되돌리지 않기 위해 사용
const _myRevs = new Map();

function _canon(p) {
    return JSON.stringify(Object.keys(p).filter(k => k !== 'rev').sort().map(k => [k, p[k]]));
}

function _setServerBase(projects) {
    _serverBase.clear();
    projects.forEach(p => _serverBase.set(p.id, { rev: p.rev, canon: _canon(p) }));
}

function _isUnchanged(p) {
    return _serverBase.get(p.id)?.canon === _canon(p);
}

async function saveToStorage(deletedIds = [], actionLabel = '', projects = AppState.projects, options = {}) {
    const normalizedProjects = _normalizeProjectList(projects);
    // 덮어쓰기 가져오기는 연도 전체를 보내고, 그 외에는 바뀐 프로젝트만 보낸다.
    const changed = options.replaceYear ? normalizedProjects : normalizedProjects
        .filter(p => !_isUnchanged(p))
        .map(p => ({ ...p, rev: _serverBase.get(p.id)?.rev ?? 0 }));
    if (!options.replaceYear && !changed.length && !deletedIds.length) return true;
    const payload = {
        projects: changed,
        deleted_ids: deletedIds,
        action_label: actionLabel
    };
    if (options.replaceYear) payload.replace_year = true;
    let freshProjects;
    try {
        const res = await fetch(apiUrl(), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ..._versionHeader() },
            body: JSON.stringify(payload)
        });
        let body = null;
        try { body = await res.json(); } catch(e) {}
        if (!res.ok) {
            let msg = body?.error || `서버 저장 실패 (${res.status})`;
            if (res.status === 409) {
                const names = (body?.conflicts || []).map(c => `'${c.name}'`).join(', ');
                msg = names
                    ? `${names} 프로젝트를 다른 사용자가 먼저 수정·삭제했습니다. 새로고침 후 다시 시도해 주세요.`
                    : '다른 사용자가 먼저 저장했습니다. 새로고침 후 다시 시도해 주세요.';
            }
            if (typeof showMsg === 'function') showMsg(msg, 'error');
            return false;
        }
        AppState.dataVersion = res.headers.get('ETag') || AppState.dataVersion;
        freshProjects = Array.isArray(body?.projects) ? _normalizeProjectList(body.projects) : normalizedProjects;
        _setServerBase(freshProjects);
        const freshById = new Map(freshProjects.map(p => [p.id, p]));
        changed.forEach(p => _myRevs.set(p.id, freshById.get(p.id)?.rev));
        deletedIds.forEach(id => _myRevs.set(id, 'deleted'));
        if (projects === AppState.projects) AppState.projects = freshProjects;
    } catch(e) {
        console.warn('서버 저장 실패:', e);
        if (typeof showMsg === 'function') showMsg('서버에 연결할 수 없어 저장하지 못했습니다.', 'error');
        return false;
    }
    try {
        localStorage.setItem(lsKey(), JSON.stringify(freshProjects));
        localStorage.setItem(lsKey() + '_meta', JSON.stringify({
            savedAt: new Date().toISOString(),
            count: freshProjects.length
        }));
    } catch(e) {}
    updateSavedInfo();
    return true;
}

async function loadFromStorage() {
    try {
        const res = await fetch(apiUrl());
        if (res.ok) {
            AppState.dataVersion = res.headers.get('ETag') || AppState.dataVersion;
            const data = await res.json();
            if (Array.isArray(data)) {
                // ID 기준 중복 제거
                const seen = new Set();
                const list = _normalizeProjectList(data)
                    .filter(p => { if (seen.has(p.id)) return false; seen.add(p.id); return true; });
                _setServerBase(list);
                return list;
            }
        }
    } catch(e) {
        console.warn('서버 연결 실패, 로컬 캐시 사용:', e);
    }
    // 서버 미응답 시에만 로컬스토리지 사용 (서버 기준 상태가 없으므로 저장 시 충돌로 거부된다)
    _serverBase.clear();
    try {
        const raw = localStorage.getItem(lsKey());
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return _normalizeProjectList(parsed);
        }
    } catch(e) {}
    return [];
}

async function initData() {
    AppState.projects = await loadFromStorage();
    renderDashboard();
    updateSavedInfo();
}

const teams = ['전체', '여신심사팀', '여신업무팀', '여신관리팀', '상품/신용평가팀', '외환팀', 'PPR팀'];
