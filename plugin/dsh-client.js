window.__ModuleLoader__.load({
  id: 'dsh-plugin-clinic-lab',
  factory: (require) => {
    const React = require('react'),
      h = React.createElement,
      exports = {}
    const css = `
      .clinic-lab-launch {
        box-sizing: border-box;
        width: calc(100% + 8px);
        height: 36px;
        margin: 4px -4px;
        padding: 6px 10px;
        border: 0;
        border-radius: 12px;
        background: transparent;
        color: var(--dsw-alias-label-secondary, #52615f);
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        font: inherit;
        transition: background-color .15s ease, color .15s ease;
      }
      .clinic-lab-launch:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover, rgba(0, 108, 91, .08));
        color: var(--dsw-alias-brand-primary, #006c5b);
      }
      .clinic-lab-launch:focus-visible {
        box-shadow: 0 0 0 2px var(--dsw-alias-border-l3, rgba(0, 108, 91, .35));
        outline: none;
      }
      .clinic-lab-launch:disabled { cursor: wait; opacity: .72; }
      .clinic-lab-launch[data-running="true"] {
        color: var(--dsw-alias-brand-primary, #006c5b);
      }
      .clinic-lab-launch[data-rail="true"] {
        width: 36px;
        height: 36px;
        margin: 4px 0;
        padding: 0;
        border-radius: 50%;
        justify-content: center;
      }
      .clinic-lab-launch svg { width: 17px; height: 17px; flex: none; }
      .clinic-lab-launch-label {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 13px;
        font-weight: 600;
      }
      .clinic-lab-launch-state {
        margin-left: auto;
        flex: none;
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary, #71807e);
      }
    `

    function EyeIcon() {
      return h(
        'svg',
        { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8 },
        h('path', {
          d: 'M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 12, cy: 12, r: 3 }),
      )
    }

    function ClinicButton({ wide = true }) {
      const [state, setState] = React.useState('idle')
      const [message, setMessage] = React.useState('')
      const starting = state === 'starting',
        running = state === 'running'

      async function open() {
        if (starting) return
        setState('starting')
        setMessage('')
        try {
          const response = await fetch('/clinic-lab/api', {
            method: 'POST',
            credentials: 'same-origin',
          })
          const result = await response.json().catch(() => ({}))
          if (!response.ok || !result.ok) throw Error(result.error || '门诊听记未能启动。')
          setState(result.running ? 'running' : 'idle')
          setMessage(result.message || '门诊听记已打开。')
        } catch (error) {
          setState('error')
          setMessage(String(error?.message || error || '门诊听记未能启动。'))
        }
      }

      const title =
        state === 'error'
          ? '重新打开门诊听记：' + message
          : running
            ? '门诊听记已打开，点击唤起窗口'
            : '打开门诊听记'
      return h(
        React.Fragment,
        null,
        h('style', null, css),
        h(
          'button',
          {
            type: 'button',
            className: 'clinic-lab-launch',
            title,
            'aria-label': title,
            'aria-busy': starting,
            'data-running': running,
            'data-rail': wide ? undefined : 'true',
            disabled: starting,
            onClick: open,
          },
          h(EyeIcon),
          wide
            ? h(
                React.Fragment,
                null,
                h('span', { className: 'clinic-lab-launch-label' }, starting ? '正在打开…' : '门诊听记'),
                h(
                  'span',
                  { className: 'clinic-lab-launch-state', 'aria-live': 'polite' },
                  state === 'error' ? '重试' : running ? '已打开' : '',
                ),
              )
            : null,
        ),
      )
    }

    exports.name = 'clinic-lab-ui'
    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      const slots = ctx.get('slots')
      if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return
      slots.inject('sidebar.footer.action', () =>
        slots.register({ name: 'sidebar.footer.action', id: 'clinic-lab', order: 5 }, ClinicButton),
      )
    }
    return exports
  },
})
