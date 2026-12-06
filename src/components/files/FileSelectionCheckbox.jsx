export default function FileSelectionCheckbox({ file, checked, onToggle }) {
  return <input
    className="file-selection-checkbox"
    type="checkbox"
    aria-label={`Select ${file.name}`}
    checked={checked}
    onClick={(event) => event.stopPropagation()}
    onDoubleClick={(event) => event.stopPropagation()}
    onChange={(event) => onToggle(file.key, event.target.checked)}
  />
}
