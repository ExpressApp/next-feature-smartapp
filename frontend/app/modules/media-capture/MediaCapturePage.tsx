import React, { FC, useEffect, useMemo, useRef, useState } from 'react'
import styled from 'styled-components'
import Button from '../../components/Button'
import FeaturePage from '../../components/FeaturePage'
import FeatureHeader from '../../components/FeatureHeader'

type CaptureKind = 'image' | 'video' | 'audio'

interface CaptureExample {
  kind: CaptureKind
  title: string
  caption: string
  code: string
}

const CAPTURE_EXAMPLES: CaptureExample[] = [
  {
    kind: 'image',
    title: 'Фото',
    caption: 'Сделать снимок встроенной камерой устройства',
    code: '<input type="file" accept="image/*" capture>',
  },
  {
    kind: 'video',
    title: 'Видео',
    caption: 'Записать видео встроенной видеокамерой устройства',
    code: '<input type="file" accept="video/*" capture>',
  },
  {
    kind: 'audio',
    title: 'Аудио',
    caption: 'Записать аудио встроенным микрофоном устройства',
    code: '<input type="file" accept="audio/*" capture>',
  },
]

const ACCEPTS: Record<CaptureKind, string> = {
  image: 'image/*',
  video: 'video/*',
  audio: 'audio/*',
}

const Card = styled.section`
  margin-top: 16px;
  padding: 12px 20px 16px;
  border: 1px solid var(--light-grey);
  border-radius: 3px;
`

const Caption = styled.p`
  margin: 0;
  font-size: ${props => Math.round(props.theme.fontScale * 13)}px;
  line-height: 19px;
  opacity: 0.8;
`

const Code = styled.code`
  display: block;
  margin: 10px 0 4px;
  padding: 8px;
  font-size: ${props => Math.round(props.theme.fontScale * 12)}px;
  line-height: 17px;
  color: var(--font-color);
  background: var(--input-bg);
  border: 1px solid var(--light-grey);
  border-radius: 3px;
  white-space: pre;
  overflow-x: auto;
`

const HiddenInput = styled.input`
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
  pointer-events: none;
`

const FileInfo = styled.dl`
  margin: 10px 0 0;
  font-size: ${props => Math.round(props.theme.fontScale * 12)}px;
  line-height: 18px;
  word-break: break-all;

  dt {
    font-weight: 700;
    opacity: 0.7;
  }

  dd {
    margin: 0 0 6px;
  }
`

const Preview = styled.img`
  display: block;
  max-width: 100%;
  margin-top: 10px;
  border-radius: 3px;
`

const VideoPreview = styled.video`
  display: block;
  max-width: 100%;
  margin-top: 10px;
  border-radius: 3px;
`

const AudioPreview = styled.audio`
  display: block;
  width: 100%;
  margin-top: 10px;
`

const Support = styled.p`
  margin: 0 0 6px;
  font-size: ${props => Math.round(props.theme.fontScale * 12)}px;
  line-height: 18px;
`

const formatSize = (size: number): string => {
  if (size < 1024) return `${size} Б`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} КБ`
  return `${(size / (1024 * 1024)).toFixed(2)} МБ`
}

const isAttributeSupported = (attribute: 'capture' | 'accept'): boolean => {
  const input = document.createElement('input')
  input.setAttribute(attribute, 'true')
  return Boolean(input[attribute])
}

const MediaCapturePage: FC = () => {
  const inputRefs = useRef<Partial<Record<CaptureKind, HTMLInputElement | null>>>({})
  const objectUrls = useRef<Partial<Record<CaptureKind, string>>>({})
  const [captures, setCaptures] = useState<Partial<Record<CaptureKind, { file: File; url: string }>>>({})

  const support = useMemo(
    () => ({
      capture: isAttributeSupported('capture'),
      accept: isAttributeSupported('accept'),
    }),
    []
  )

  useEffect(() => {
    const urls = objectUrls.current

    return () => {
      Object.values(urls).forEach(url => URL.revokeObjectURL(url))
    }
  }, [])

  const handleButtonClick = (kind: CaptureKind) => inputRefs.current[kind]?.click()

  const handleFileChange = (kind: CaptureKind, event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Позволяем повторно выбрать тот же файл: без сброса value change не сработает
    event.target.value = ''

    if (!file) return

    if (objectUrls.current[kind]) URL.revokeObjectURL(objectUrls.current[kind]!)
    const url = URL.createObjectURL(file)
    objectUrls.current[kind] = url

    setCaptures(prev => ({ ...prev, [kind]: { file, url } }))
  }

  return (
    <FeaturePage>
      <FeatureHeader name="Атрибут capture" />
      <Support>
        Поддержка атрибутов: <b>@capture — {support.capture ? 'есть' : 'нет'}</b>,{' '}
        <b>@accept — {support.accept ? 'есть' : 'нет'}</b>
      </Support>
      {CAPTURE_EXAMPLES.map(({ kind, title, caption, code }) => {
        const capture = captures[kind]

        return (
          <Card key={kind}>
            <Caption>{caption}</Caption>
            <Code>{code}</Code>
            <Button
              onClick={() => handleButtonClick(kind)}
              id={`capture-${kind}`}
              title={title}
              icon={kind === 'image' ? 'photo_camera' : kind === 'video' ? 'videocam' : 'mic'}
            />
            <HiddenInput
              ref={element => {
                inputRefs.current[kind] = element
              }}
              type="file"
              accept={ACCEPTS[kind]}
              capture
              onChange={event => handleFileChange(kind, event)}
              id={`capture-input-${kind}`}
            />
            {capture && (
              <>
                <FileInfo>
                  <dt>Имя файла</dt>
                  <dd id={`file-name-${kind}`}>{capture.file.name}</dd>
                  <dt>MIME-тип</dt>
                  <dd id={`file-type-${kind}`}>{capture.file.type || 'не определён'}</dd>
                  <dt>Размер</dt>
                  <dd id={`file-size-${kind}`}>{formatSize(capture.file.size)}</dd>
                </FileInfo>
                {kind === 'image' && <Preview src={capture.url} alt={capture.file.name} />}
                {kind === 'video' && <VideoPreview src={capture.url} controls playsInline />}
                {kind === 'audio' && <AudioPreview src={capture.url} controls />}
              </>
            )}
          </Card>
        )
      })}
    </FeaturePage>
  )
}

export default MediaCapturePage
