import { useEffect, useId, useRef, useState } from "react";
import "./rentalQuantity.css";

export default function RentalQuantityDialog({ name, available, onCancel, onConfirm }) {
  const dialog = useRef(null);
  const titleId = useId();
  const [value, setValue] = useState("1");
  const quantity = Number(value);
  const valid = Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= available;

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog ref={dialog} className="rental-quantity-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onCancel(); }}>
      <form onSubmit={event => { event.preventDefault(); if (valid) onConfirm(quantity); }}>
        <h2 id={titleId}>{name} 대여 수량</h2>
        <p>담을 수 있는 수량 <strong>{available}개</strong></p>
        <div className="rental-quantity-stepper">
          <button type="button" aria-label="수량 줄이기" disabled={quantity <= 1 || available < 1}
            onClick={() => setValue(String(Math.min(available, Math.max(1, Math.floor(quantity) - 1))))}>−</button>
          <input type="number" inputMode="numeric" aria-label="대여 수량" min="1" max={available} step="1"
            required value={value} onChange={event => setValue(event.target.value)} />
          <button type="button" aria-label="수량 늘리기" disabled={quantity >= available || available < 1}
            onClick={() => setValue(String(Math.max(1, Math.floor(quantity) + 1)))}>+</button>
        </div>
        <div className="rental-quantity-actions">
          <button type="button" onClick={onCancel}>취소</button>
          <button type="submit" disabled={!valid}>{valid ? quantity + "개 " : ""}장바구니에 담기</button>
        </div>
      </form>
    </dialog>
  );
}
