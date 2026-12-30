import type { FontScale, LocalSettings, ManifestSubject, PracticeMode, ThemeMode } from '../../types'
import { EyeIcon, FileTextIcon, MonitorIcon, MoonIcon, SunIcon } from '../Icons'

const FONT_SCALE_OPTIONS: ReadonlyArray<{ value: FontScale; label: string; hint: string }> = [
  { value: 'normal', label: '标准', hint: '100%' },
  { value: 'large', label: '较大', hint: '112%' },
  { value: 'xlarge', label: '超大', hint: '124%' },
]

interface Props {
  settings: LocalSettings
  subjects?: ManifestSubject[]
  onUpdateSettings: (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)) => Promise<boolean>
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Settings section for theme selection, subject visibility, default practice mode,
 * shuffle/auto-advance toggles, and reading font scaling.
 */
export function AppearancePreferencesCard({ settings, subjects = [], onUpdateSettings, onNotify }: Props) {
  const currentTheme: ThemeMode = settings.theme === 'dark' || settings.theme === 'light' ? settings.theme : 'system'
  const hiddenSubjectSet = new Set(settings.hiddenSubjectCodes ?? [])
  const visibleSubjectCount = subjects.filter((subject) => !hiddenSubjectSet.has(subject.code)).length

  function handleSelectTheme(theme: ThemeMode) {
    void onUpdateSettings((prev) => ({ ...prev, theme }))
  }

  async function handleSelectDefaultMode(mode: PracticeMode) {
    const ok = await onUpdateSettings((prev) => ({ ...prev, defaultMode: mode }))
    if (ok) {
      onNotify(mode === 'study' ? '默认已切换为「逐题即看」模式' : '默认已切换为「模考交卷」模式', 'info')
    }
  }

  async function handleToggleSubject(subject: ManifestSubject, checked: boolean) {
    if (!checked && subjects.length > 0 && visibleSubjectCount <= 1) return
    const ok = await onUpdateSettings((prev) => {
      const hidden = new Set(prev.hiddenSubjectCodes ?? [])
      if (checked) hidden.delete(subject.code)
      else hidden.add(subject.code)
      // Keep at least one subject visible so the home dashboard always has a subject to show.
      if (subjects.length > 0 && subjects.every((item) => hidden.has(item.code))) {
        return prev
      }
      const nextHidden = Array.from(hidden).sort()
      const next: LocalSettings = { ...prev }
      if (nextHidden.length > 0) next.hiddenSubjectCodes = nextHidden
      else delete next.hiddenSubjectCodes
      return next
    })
    if (!ok) return
    onNotify(checked ? `已显示科目「${subject.shortName}」` : `已隐藏科目「${subject.shortName}」`, 'info')
  }

  return (
    <section id="settings-appearance" className="sectionCard" tabIndex={-1} aria-labelledby="appearance-title">
      <h2 id="appearance-title" className="sectionTitle">
        外观主题与刷题偏好
      </h2>
      <p className="sectionSub">按阅读环境随时切换，刷题过程中也能在右上角一键切换。</p>

      <div className="prefGroup">
        <div className="prefLabel">界面外观</div>
        <div className="themeCardGrid threeCols">
          <button
            type="button"
            className={`themeChoiceCard${currentTheme === 'light' ? ' active' : ''}`}
            aria-pressed={currentTheme === 'light'}
            onClick={() => handleSelectTheme('light')}
          >
            <span className="themeSwatch light" aria-hidden="true">
              <i />
              <b />
            </span>
            <div className="themeChoiceText">
              <strong>
                <SunIcon size={14} /> 液态玻璃 · 日间
              </strong>
              <span>雾蓝玻璃、柔和彩色背景与蓝色强调</span>
            </div>
          </button>

          <button
            type="button"
            className={`themeChoiceCard${currentTheme === 'dark' ? ' active' : ''}`}
            aria-pressed={currentTheme === 'dark'}
            onClick={() => handleSelectTheme('dark')}
          >
            <span className="themeSwatch dark" aria-hidden="true">
              <i />
              <b />
            </span>
            <div className="themeChoiceText">
              <strong>
                <MoonIcon size={14} /> 液态玻璃 · 夜间
              </strong>
              <span>深空玻璃、冷蓝光晕与高对比文字</span>
            </div>
          </button>

          <button
            type="button"
            className={`themeChoiceCard${currentTheme === 'system' ? ' active' : ''}`}
            aria-pressed={currentTheme === 'system'}
            onClick={() => handleSelectTheme('system')}
          >
            <span className="themeSwatch system" aria-hidden="true">
              <i />
              <b />
            </span>
            <div className="themeChoiceText">
              <strong>
                <MonitorIcon size={14} /> 跟随系统
              </strong>
              <span>自动同步设备浅色 / 深色外观</span>
            </div>
          </button>
        </div>
      </div>

      <div className="prefGroup">
        <div className="prefLabel">默认刷题模式</div>
        <div className="themeCardGrid">
          <button
            type="button"
            className={`themeChoiceCard${settings.defaultMode === 'exam' ? ' active' : ''}`}
            aria-pressed={settings.defaultMode === 'exam'}
            onClick={() => handleSelectDefaultMode('exam')}
          >
            <span className="prefIconBubble">
              <FileTextIcon size={18} />
            </span>
            <div className="themeChoiceText">
              <strong>模考交卷</strong>
              <span>整组作答完后统一判分出成绩</span>
            </div>
          </button>

          <button
            type="button"
            className={`themeChoiceCard${settings.defaultMode === 'study' ? ' active' : ''}`}
            aria-pressed={settings.defaultMode === 'study'}
            onClick={() => handleSelectDefaultMode('study')}
          >
            <span className="prefIconBubble teal">
              <EyeIcon size={18} />
            </span>
            <div className="themeChoiceText">
              <strong>逐题即看</strong>
              <span>每选完一题立刻核对答案和解析</span>
            </div>
          </button>
        </div>
      </div>

      {subjects.length > 0 && (
        <div className="prefGroup">
          <div className="prefLabel" id="subject-visibility-label">
            显示科目
          </div>
          <div className="prefToggleStack" role="group" aria-labelledby="subject-visibility-label">
            {subjects.map((subject) => {
              const visible = !hiddenSubjectSet.has(subject.code)
              const isLastVisible = visible && visibleSubjectCount <= 1
              return (
                <label key={subject.code} className="checkboxRow">
                  <input
                    type="checkbox"
                    data-subject-toggle={subject.code}
                    checked={visible}
                    disabled={isLastVisible}
                    onChange={(e) => void handleToggleSubject(subject, (e.target as HTMLInputElement).checked)}
                  />
                  <span className="checkboxText">
                    <strong>{subject.name}</strong>
                    <small>
                      {subject.shortName} · {subject.eligibleCount} 题{subject.lectureFile ? ' · 含讲义' : ''}
                    </small>
                  </span>
                </label>
              )
            })}
          </div>
          <p className="sectionSub">
            取消勾选后不再出现在首页科目切换与全库联查中；已有学习记录仍可在记录页查看，至少保留一个科目。
          </p>
        </div>
      )}

      <div className="prefGroup">
        <div className="prefLabel">出题与反馈微调</div>
        <div className="prefToggleStack">
          <label className="checkboxRow">
            <input
              type="checkbox"
              checked={Boolean(settings.shuffleQuestions)}
              onChange={(e) => {
                const checked = (e.target as HTMLInputElement).checked
                void onUpdateSettings((prev) => ({ ...prev, shuffleQuestions: checked }))
              }}
            />
            <span className="checkboxText">
              <strong>乱序出题</strong>
              <small>每次开练随机打乱题序</small>
            </span>
          </label>
          <label className="checkboxRow">
            <input
              type="checkbox"
              checked={Boolean(settings.shuffleOptions)}
              onChange={(e) => {
                const checked = (e.target as HTMLInputElement).checked
                void onUpdateSettings((prev) => ({ ...prev, shuffleOptions: checked }))
              }}
            />
            <span className="checkboxText">
              <strong>选项洗牌</strong>
              <small>打乱选项顺序，揭晓后标注原卷字母</small>
            </span>
          </label>
          <label className="checkboxRow">
            <input
              type="checkbox"
              checked={Boolean(settings.autoAdvanceOnCorrect)}
              onChange={(e) => {
                const checked = (e.target as HTMLInputElement).checked
                void onUpdateSettings((prev) => ({ ...prev, autoAdvanceOnCorrect: checked }))
              }}
            />
            <span className="checkboxText">
              <strong>答对自动跳题</strong>
              <small>逐题模式下答对 1.5 秒后跳下一题</small>
            </span>
          </label>
          <label className="checkboxRow">
            <input
              type="checkbox"
              checked={Boolean(settings.instantCheckSingleChoice)}
              onChange={(e) => {
                const checked = (e.target as HTMLInputElement).checked
                void onUpdateSettings((prev) => ({ ...prev, instantCheckSingleChoice: checked }))
              }}
            />
            <span className="checkboxText">
              <strong>逐题看单选即刻核对</strong>
              <small>逐题模式下单选点选即核对（多选/不定项仍手动）</small>
            </span>
          </label>
          <label className="checkboxRow">
            <input
              type="checkbox"
              checked={Boolean(settings.disableCharacterShortcuts)}
              onChange={(e) => {
                const checked = (e.target as HTMLInputElement).checked
                void onUpdateSettings((prev) => ({ ...prev, disableCharacterShortcuts: checked }))
              }}
            />
            <span className="checkboxText">
              <strong>关闭字符快捷键</strong>
              <small>停用字母/数字/Shift 快捷键</small>
            </span>
          </label>
        </div>
      </div>

      <div className="prefGroup">
        <div className="prefLabel">阅读字号</div>
        <div className="fontScaleGroup" role="group" aria-label="阅读字号">
          {FONT_SCALE_OPTIONS.map((opt) => {
            const active = (settings.fontScale ?? 'normal') === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                className={`fontScaleCard${active ? ' active' : ''}`}
                aria-pressed={active}
                onClick={() => {
                  void onUpdateSettings((prev) => ({ ...prev, fontScale: opt.value }))
                }}
              >
                <strong>{opt.label}</strong>
                <span>{opt.hint}</span>
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}
