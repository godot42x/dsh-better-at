window.__ModuleLoader__.load({
  id: 'dsh-better-at',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'settings.betterAt'
    const KEY = 'dsh-better-at#better-at'

    const zh = {
      title: '更好的 @ 补全',
      includeHiddenPaths: '包含 dot 文件与目录',
      includeHiddenPathsHint: '允许裸 @ 查询命中含点号前缀段的路径（例如 .agent/skills）。',
      respectGitignore: '遵循 .gitignore',
      respectGitignoreHint: '发现候选项时应用 .gitignore、.ignore、.git/info/exclude 与全局排除规则。',
      unavailable: '配置尚未就绪或当前不可写。',
      summary: '控制隐藏路径与 gitignore 过滤。',
    }
    const en = {
      title: 'Better @ completion',
      includeHiddenPaths: 'Include dot files and folders',
      includeHiddenPathsHint: 'Allow paths with a dot-prefixed segment (for example .agent/skills) in bare @ queries.',
      respectGitignore: 'Respect .gitignore',
      respectGitignoreHint: 'Apply .gitignore, .ignore, .git/info/exclude and global excludes when discovering candidates.',
      unavailable: 'Configuration is not ready or is read-only.',
      summary: 'Toggle hidden paths and gitignore filtering.',
    }

    function Row(props) {
      return h('label', {
        style: {
          display: 'flex', alignItems: 'flex-start', gap: '10px',
          padding: '10px 0', cursor: props.disabled ? 'default' : 'pointer',
          opacity: props.disabled ? 0.6 : 1,
        },
      },
        h('input', {
          type: 'checkbox',
          checked: props.checked,
          disabled: props.disabled,
          onChange: event => props.onToggle(event.target.checked),
          style: { marginTop: '3px' },
        }),
        h('span', null,
          h('span', { style: { display: 'block', fontWeight: 600 } }, props.label),
          h('span', { style: { display: 'block', opacity: 0.72, fontSize: '0.9em' } }, props.hint)))
    }

    function ConfigPage(props) {
      const t = props.t
      if (props.view !== 'page') return h('span', null, t('summary'))
      const form = props.form
      const state = form && form.state
      const ready = !!state && state.status === 'ready' && state.writable
      const value = (state && state.value) || {}
      const set = (field, checked) => {
        if (!ready || !form) return
        void form.mutate([{ op: 'set', path: [field], value: checked }], state.revision)
      }
      return h('div', { style: { display: 'grid', gap: '2px' } },
        h(Row, {
          label: t('includeHiddenPaths'), hint: t('includeHiddenPathsHint'),
          checked: value.includeHiddenPaths !== false, disabled: !ready,
          onToggle: checked => set('includeHiddenPaths', checked),
        }),
        h(Row, {
          label: t('respectGitignore'), hint: t('respectGitignoreHint'),
          checked: value.respectGitignore !== false, disabled: !ready,
          onToggle: checked => set('respectGitignore', checked),
        }),
        ready ? null : h('p', { style: { opacity: 0.7, fontSize: '0.9em' } }, t('unavailable')))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'better-at: dictionaries')
        const t = ctx.locale.bind(NS)
        const Page = props => h(ConfigPage, { ...props, t })
        ctx.effect(() => ctx.configForms.whileServed(['better-at'], () =>
          ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config', key: KEY, locale: NS,
          }, Page))), 'better-at: config page')
      },
    }
  },
})
