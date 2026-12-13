import { useEffect, useState } from 'react';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';

// 原版表单输入：custom-input > label.m-0 + input.form-input + errorMessage / passHideShow
export default function Input({
  label,
  name,
  id,
  type = 'text',
  onChange,
  newClass,
  value,
  defaultValue,
  errorMessage,
  placeholder,
  disabled,
  onFocus,
  readOnly,
  onKeyPress,
  checked,
  onClick,
  required,
  style,
  accept,
  fieldClass,
  labelShow,
}) {
  const [curType, setCurType] = useState(type);

  useEffect(() => {
    const prevent = (e) => {
      if (document.activeElement.type === 'number') e.preventDefault();
    };
    document.addEventListener('wheel', prevent, { passive: false });
    return () => document.removeEventListener('wheel', prevent);
  }, []);

  return (
    <div
      className={`custom-input ${type} ${newClass || ''} ${type === 'gender' ? 'me-2 mb-0' : ''}`}
    >
      {false === labelShow ? (
        ' '
      ) : (
        <label className="m-0" htmlFor={id || name}>
          {label}
        </label>
      )}
      <input
        type={curType}
        id={id || name}
        className={`${type === 'file' ? 'form-control' : 'form-input'}  ${fieldClass || ''}`}
        onChange={onChange}
        value={value}
        defaultValue={defaultValue}
        name={name}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        onKeyDown={onKeyPress}
        checked={checked}
        onClick={onClick}
        required={required}
        onFocus={onFocus}
        style={style}
        accept={accept}
        autoComplete="off"
      />
      {type !== 'search' && errorMessage && <p className="errorMessage">{errorMessage}</p>}
      {type === 'password' && (
        <div
          className="passHideShow"
          onClick={() => setCurType(curType === 'password' ? 'text' : 'password')}
        >
          {curType === 'password' ? (
            <VisibilityOff sx={{ fill: '#c9c9c9' }} />
          ) : (
            <Visibility sx={{ fill: '#c9c9c9' }} />
          )}
        </div>
      )}
      {type === 'search' && !value && (
        <div className="searching">
          <i className="fa-solid fa-magnifying-glass"></i>
        </div>
      )}
    </div>
  );
}
