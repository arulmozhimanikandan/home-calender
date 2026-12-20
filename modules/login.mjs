const loginForm = document.createElement('form');
loginForm.id = 'loginForm';

const usernameInput = document.createElement('input');
usernameInput.type = 'text';
usernameInput.name = 'username';
usernameInput.placeholder = 'Username';
loginForm.appendChild(usernameInput);

const passwordInput = document.createElement('input');
passwordInput.type = 'password';
passwordInput.name = 'password';
passwordInput.placeholder = 'Password';
loginForm.appendChild(passwordInput);

const submitButton = document.createElement('button');
submitButton.type = 'submit';
submitButton.textContent = 'Login';
loginForm.appendChild(submitButton);

loginForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const username = usernameInput.value;
    const password = passwordInput.value;
    console.log('Username:', username);
    console.log('Password:', password);
});

export { loginForm };