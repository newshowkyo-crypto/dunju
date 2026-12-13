// 原版按钮：themeBtn text-center + newClass + btnColor
export default function Button({
  newClass,
  btnColor,
  btnName,
  onClick,
  style,
  btnIcon,
  label,
  disabled,
  type = 'button',
}) {
  return (
    <button
      aria-label={label}
      title={label}
      className={`themeBtn text-center ${newClass || ''} ${btnColor || ''}`}
      onClick={onClick}
      style={style}
      disabled={disabled}
      type={type}
    >
      {btnIcon ? (
        <>
          {btnIcon}
          {btnName}
        </>
      ) : (
        btnName
      )}
    </button>
  );
}
