// 原版按钮：themeBtn text-center + newClass + btnColor
export default function Button({
  newClass,
  btnColor,
  btnName,
  onClick,
  style,
  btnIcon,
  disabled,
  type,
}) {
  return (
    <button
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
