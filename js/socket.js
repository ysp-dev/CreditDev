// ── 실시간 협업: Socket.IO 클라이언트 ───────────────────

const _lockedProjects = new Map(); // projId → { sessionId, userName }

// 브라우저 탭 단위 세션 ID (새로고침해도 유지)
const _mySessionId = (() => {
    let id = sessionStorage.getItem('si-session-id');
    if (!id) {
        id = Date.now().toString(36) + Math.random().toString(36).slice(2);
        sessionStorage.setItem('si-session-id', id);
    }
    return id;
})();

let _socket = null;

function _initSocket() {
    if (typeof io === 'undefined') {
        console.warn('[Socket] socket.io 클라이언트 로드 실패 — 오프라인 모드');
        return;
    }
    try {
        // 재연결은 무제한 — 서버 재시작/PC 절전 후에도 새로고침 없이 복구된다.
        _socket = io({ reconnectionDelay: 2000, reconnectionDelayMax: 10000 });

        let _wasDisconnected = false;
        _socket.on('disconnect', () => { _wasDisconnected = true; });
        _socket.on('connect', async () => {
            if (!_wasDisconnected) return;
            _wasDisconnected = false;
            // 끊긴 동안 서버가 내 잠금을 풀었으므로 다시 잡는다.
            if (AppState.editingProjectId != null) lockProject(AppState.editingProjectId);
            // 끊긴 동안 놓친 변경을 다시 받는다. (편집 중이면 입력 보호를 위해 건너뜀)
            if (AppState.currentScreen === 'admin' && (AppState.formDirty || AppState.editingProjectId)) return;
            AppState.projects = await loadFromStorage();
            renderDashboard();
        });

        // 다른 사용자가 먼저 잠근 프로젝트 — 저장 시 충돌 검사로 데이터는 보호되므로 안내만 한다.
        _socket.on('lock_denied', ({ projId, userName }) => {
            if (projId !== AppState.editingProjectId) return;
            showMsg(`'${userName}'님이 먼저 편집을 시작했습니다. 저장하면 충돌할 수 있습니다.`, 'warn');
        });

        // 다른 사용자가 저장한 데이터를 즉시 반영
        _socket.on('projects_updated', ({ year, projects, from_localhost, action_label, etag }) => {
            // year === null: 전체 초기화 — 현재 연도 데이터를 비운다
            if (year === null || year === undefined) {
                if (etag) AppState.dataVersion = etag;
                AppState.projects = [];
                _setServerBase([]);
                renderDashboard();
                showMsg('관리자가 전체 데이터를 초기화했습니다.');
                return;
            }
            if (year !== AppState.currentYear) return; // 다른 연도는 무시
            if (!Array.isArray(projects)) return;
            // 어드민 편집 중에는 AppState를 덮어쓰지 않음 (편집 내용 유실 방지)
            // 서버 기준 상태(_serverBase)도 같이 두어야 내 저장이 남의 최신본을 옛 내용으로 덮지 않는다.
            if (AppState.currentScreen === 'admin' && (AppState.formDirty || AppState.editingProjectId)) return;
            if (etag) AppState.dataVersion = etag;
            const fresh = _normalizeProjectList(projects);
            _setServerBase(fresh);
            if (JSON.stringify(fresh) === JSON.stringify(AppState.projects)) return;
            AppState.projects = fresh;
            renderDashboard();
            showMsg('다른 사용자가 데이터를 업데이트했습니다.');
        });

        // 접속 시 현재 잠금 상태 수신
        _socket.on('lock_sync', (locks) => {
            _lockedProjects.clear();
            (locks || []).forEach(({ projId, sessionId, userName }) => {
                if (sessionId !== _mySessionId) _lockedProjects.set(projId, { sessionId, userName });
            });
            _applyLockBadges();
        });

        // 다른 사용자가 편집 시작
        _socket.on('project_locked', ({ projId, sessionId, userName }) => {
            if (sessionId === _mySessionId) return;
            _lockedProjects.set(projId, { sessionId, userName });
            _applyLockBadges();
        });

        // 외부 사용자 변경 시 admin room으로 서버가 직접 전송
        _socket.on('admin_notify', ({ action_label }) => {
            showAdminBanner(action_label ? `다른 사용자: ${action_label}` : '다른 사용자가 데이터를 업데이트했습니다.');
        });

        // 편집 완료/취소
        _socket.on('project_unlocked', ({ projId }) => {
            _lockedProjects.delete(projId);
            _applyLockBadges();
        });

    } catch (e) {
        console.warn('[Socket] 초기화 실패:', e);
    }
}

// renderDashboard 이후 잠금 배지 DOM 적용
function _applyLockBadges() {
    document.querySelectorAll('[data-proj-id]').forEach(el => {
        const projId = parseInt(el.dataset.projId);
        const lock = _lockedProjects.get(projId);
        let badge = el.querySelector('.lock-badge');
        if (lock) {
            if (!badge) {
                badge = document.createElement('div');
                badge.className = 'lock-badge';
                el.appendChild(badge);
            }
            badge.textContent = `✏ ${lock.userName} 편집 중`;
        } else {
            badge?.remove();
        }
    });
}

// renderDashboard를 래핑해 렌더 후 항상 배지 적용
(function () {
    const _orig = window.renderDashboard;
    if (typeof _orig === 'function') {
        window.renderDashboard = function (...args) {
            _orig.apply(this, args);
            _applyLockBadges();
        };
    }
})();

// ── 공개 API ─────────────────────────────────────────

function isProjectLocked(projId) {
    return _lockedProjects.has(projId);
}

// 편집 잠금에 표시할 내 이름 — 처음 편집할 때 한 번 묻고 브라우저에 기억한다.
function _myUserName() {
    let name = '';
    try { name = localStorage.getItem('si-user-name') || ''; } catch(e) {}
    if (!name) {
        name = (prompt('편집 중 다른 사용자에게 표시할 이름을 입력하세요.') || '').trim().slice(0, 20);
        if (name) try { localStorage.setItem('si-user-name', name); } catch(e) {}
    }
    return name || '이름 없는 사용자';
}

function lockProject(projId) {
    if (!_socket?.connected) return;
    _socket.emit('lock_project', {
        projId,
        sessionId: _mySessionId,
        userName:  _myUserName(),
    });
}

function unlockProject(projId) {
    if (!_socket?.connected || projId == null) return;
    _socket.emit('unlock_project', { projId, sessionId: _mySessionId });
}

// 페이지 종료/새로고침 시 내 잠금 해제
window.addEventListener('beforeunload', () => {
    if (AppState.editingProjectId != null) unlockProject(AppState.editingProjectId);
});
