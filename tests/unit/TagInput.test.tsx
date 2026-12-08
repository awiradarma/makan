import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { TagInput } from '@/components/TagInput'

function Harness({ initial = [] as string[], onChange = vi.fn() }) {
  const [tags, setTags] = useState(initial)
  return (
    <TagInput
      tags={tags}
      onChange={(t) => {
        onChange(t)
        setTags(t)
      }}
    />
  )
}

const field = () => screen.getByRole('textbox')

describe('TagInput', () => {
  it('shows the placeholder only while there are no tags', () => {
    const { rerender } = render(<TagInput tags={[]} onChange={() => {}} placeholder="cuisine..." />)
    expect(field()).toHaveAttribute('placeholder', 'cuisine...')
    rerender(<TagInput tags={['thai']} onChange={() => {}} placeholder="cuisine..." />)
    expect(field()).toHaveAttribute('placeholder', '')
  })

  it('uses a sensible default placeholder', () => {
    render(<TagInput tags={[]} onChange={() => {}} />)
    expect(field()).toHaveAttribute('placeholder', 'Add tag...')
  })

  it('renders existing tags with a leading #', () => {
    render(<TagInput tags={['thai', 'spicy']} onChange={() => {}} />)
    expect(screen.getByText('#thai')).toBeInTheDocument()
    expect(screen.getByText('#spicy')).toBeInTheDocument()
  })

  it('adds a tag on Enter and clears the input', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await userEvent.type(field(), 'vegan{Enter}')
    expect(onChange).toHaveBeenLastCalledWith(['vegan'])
    expect(field()).toHaveValue('')
    expect(screen.getByText('#vegan')).toBeInTheDocument()
  })

  it('adds a tag on comma', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await userEvent.type(field(), 'dessert,')
    expect(onChange).toHaveBeenLastCalledWith(['dessert'])
  })

  it('strips a leading # and trims whitespace', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await userEvent.type(field(), '  #spicy  {Enter}')
    expect(onChange).toHaveBeenLastCalledWith(['spicy'])
  })

  it('ignores empty input', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await userEvent.type(field(), '   {Enter}')
    await userEvent.type(field(), '#{Enter}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not add duplicates (exact match)', async () => {
    const onChange = vi.fn()
    render(<Harness initial={['thai']} onChange={onChange} />)
    await userEvent.type(field(), 'thai{Enter}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('treats tags as case-sensitive (characterization)', async () => {
    const onChange = vi.fn()
    render(<Harness initial={['thai']} onChange={onChange} />)
    await userEvent.type(field(), 'Thai{Enter}')
    expect(onChange).toHaveBeenLastCalledWith(['thai', 'Thai'])
  })

  it('removes the last tag on Backspace when the input is empty', async () => {
    const onChange = vi.fn()
    render(<Harness initial={['a', 'b']} onChange={onChange} />)
    await userEvent.click(field())
    await userEvent.keyboard('{Backspace}')
    expect(onChange).toHaveBeenLastCalledWith(['a'])
  })

  it('does not remove a tag on Backspace while typing', async () => {
    const onChange = vi.fn()
    render(<Harness initial={['a']} onChange={onChange} />)
    await userEvent.type(field(), 'xy{Backspace}')
    expect(onChange).not.toHaveBeenCalled()
    expect(field()).toHaveValue('x')
  })

  it('removes a specific tag via its ✕ button', async () => {
    const onChange = vi.fn()
    render(<Harness initial={['a', 'b', 'c']} onChange={onChange} />)
    const buttons = screen.getAllByRole('button')
    await userEvent.click(buttons[1])
    expect(onChange).toHaveBeenLastCalledWith(['a', 'c'])
  })
})
