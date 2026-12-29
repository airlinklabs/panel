import { ApiError } from '../lib/api.ts'
import { history } from '../lib/place.ts'
import { toastError } from '../ui/core.tsx'

/** What a frame does not allow: plain links into the panel, and downloads. */
export function startEmbed() {
  const refuse = () => toastError(new ApiError(409, 'demo_unavailable', {}))
  addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a')
    const to = a?.getAttribute('href')
    if (!a || !to || e.defaultPrevented) return
    if (a.hasAttribute('download') || to.startsWith('/api/')) {
      e.preventDefault()
      refuse()
    } else if (to.startsWith('/')) {
      e.preventDefault()
      history.push(to)
    }
  })
  const click = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () {
    this.hasAttribute('download') ? refuse() : click.call(this)
  }
}
