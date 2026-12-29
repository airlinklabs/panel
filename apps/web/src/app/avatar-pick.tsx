import { api } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { Avatar, newPicture } from './avatar.tsx'
import { ImagePick } from './image-pick.tsx'

/** The picture of the own account, with a menu to change it. */
export function Picture({ id }: { id: string }) {
  return (
    <div className="flex items-center gap-4">
      <ImagePick
        label={t('Change picture')}
        value={null}
        canRemove
        store="none"
        size={[256, 256]}
        className="size-16"
        onChange={async (image) => {
          if (image) await api.put('/account/avatar', { body: { image } })
          else await api.delete('/account/avatar')
          newPicture()
        }}
      >
        <Avatar id={id} className="size-full" />
      </ImagePick>
    </div>
  )
}
