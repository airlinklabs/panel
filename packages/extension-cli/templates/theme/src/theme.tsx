import { defineTheme } from '@airlink/theme-sdk'

export default defineTheme({
  EmptyState: ({ title, hint, action }) => (
    <section style={{ textAlign: 'center', padding: 48 }}>
      <h2>{title}</h2>
      <p>{hint}</p>
      {action}
    </section>
  ),
})
