import { type PluginInterface, usePluginApi } from '@airlink/plugin-sdk/ui'
import { useEffect, useState } from 'react'

function Hello({ pluginId }: { pluginId: string }) {
  const api = usePluginApi(pluginId)
  const [text, setText] = useState('')
  useEffect(() => {
    void api<{ text: string }>('GET', '/hello').then((r) => setText(r.text))
  }, [api])
  return <p>{text}</p>
}
export default { slots: { 'server.overview': { component: Hello } } } satisfies PluginInterface
