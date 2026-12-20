import type { FontScale, LocalSettings, PracticeMode, ThemeMode } from '../../types'
import { EyeIcon, FileTextIcon, MonitorIcon, MoonIcon, SunIcon } from '../Icons'

const FONT_SCALE_OPTIONS: ReadonlyArray<{ value: FontScale; label: string; hint: string }> = [
  { value: 'normal', label: '标准', hint: '100%' },
  { value: 'large', label: '较大', hint: '112%' },
  { value: 'xlarge', label: '超大', hint: '124%' },
]

interface Props {
  settings: LocalSettings
  onUpdateSettings: (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)) => Promise<boolean>
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Settings section for theme selection, default practice mode,
 * shuffle/auto-advance toggles, and reading font scaling.
 */
export function AppearancePreferencesCard({ settings, onUpdateSettings, onNotify }: Props) {
  const currentTheme: ThemeMode = settings.theme === 'dark' || settings.theme === 'light' ? settings.theme : 'system'

  function handleSelectTheme(theme: ThemeMode) {
    void onUpdateSettings((prev) => ({ ...prev, theme }))
  }

  async function handleSelectDefaultMode(mode: PracticeMode) {
    const ok = await onUpdateSettings((prev) => ({ ...prev, defaultMode: mode }))
    if (ok) {
      onNotify(mode === 'study' ? '默认已切换为「逐题即看」模式' : '默认已切换为「模考交卷」模式', 'info')
    }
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
              <small>每次开练随机打乱题目顺序，避免记住原卷题号</small>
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
              <small>每题确定性打乱选项顺序，揭晓答案后自动标注原卷字母</small>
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
              <small>逐题即看模式下答对后停留 1.5 秒跳转下一题，随时可点「留在本题」取消</small>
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
              <small>逐题即看模式下，点击单选题选项后立即核对答案与解析（多选/不定项仍需手动核对）</small>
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
              <small>停用字母、数字及 Shift + 字母快捷键</small>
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
