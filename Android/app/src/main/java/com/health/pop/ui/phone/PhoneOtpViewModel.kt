package com.health.pop.ui.phone

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.health.pop.core.network.ApiResult
import com.health.pop.data.repository.AuthRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PhoneOtpUiState(
    val phone: String = "",
    val otp: String = "",
    val linkCode: String? = null,
    val instruction: String? = null,
    val message: String? = null,
    val errorMessage: String? = null,
    val isLoading: Boolean = false,
    val verified: Boolean = false,
    val verifiedPhone: String? = null
)

class PhoneOtpViewModel(private val authRepository: AuthRepository) : ViewModel() {

    private val _uiState = MutableStateFlow(
        authRepository.currentUser.value?.let { user ->
            PhoneOtpUiState(
                phone = user.phoneNumber.orEmpty(),
                verified = user.phoneVerified,
                verifiedPhone = if (user.phoneVerified) user.phoneNumber else null
            )
        } ?: PhoneOtpUiState()
    )
    val uiState: StateFlow<PhoneOtpUiState> = _uiState.asStateFlow()

    fun onPhoneChange(value: String) {
        val digits = value.filter { it.isDigit() || it == '+' }.take(15)
        _uiState.update {
            it.copy(
                phone = digits,
                errorMessage = null,
                linkCode = if (digits == it.phone) it.linkCode else null,
                instruction = if (digits == it.phone) it.instruction else null
            )
        }
    }

    fun onOtpChange(value: String) {
        _uiState.update { it.copy(otp = value.filter { ch -> ch.isDigit() }.take(6), errorMessage = null) }
    }

    fun createLinkCode() {
        val phone = _uiState.value.phone.trim()
        if (phone.isBlank()) {
            _uiState.update { it.copy(errorMessage = "Vui lòng nhập số điện thoại.") }
            return
        }
        if (_uiState.value.isLoading) return
        _uiState.update { it.copy(isLoading = true, errorMessage = null, message = null) }
        viewModelScope.launch {
            when (val result = authRepository.requestPhoneLinkCode(phone)) {
                is ApiResult.Success -> _uiState.update {
                    it.copy(
                        isLoading = false,
                        linkCode = result.data.code,
                        instruction = result.data.instruction ?: "Mở Zalo, nhắn cho bot: /lienket ${result.data.code}",
                        message = "Đã tạo mã liên kết. Hãy gửi lệnh bên dưới cho bot Zalo."
                    )
                }
                is ApiResult.Error -> _uiState.update {
                    it.copy(isLoading = false, errorMessage = result.message)
                }
                else -> _uiState.update { it.copy(isLoading = false, errorMessage = "Không tạo được mã liên kết.") }
            }
        }
    }

    fun resendOtp() {
        val phone = _uiState.value.phone.trim()
        if (phone.isBlank() || _uiState.value.linkCode.isNullOrBlank()) return
        if (_uiState.value.isLoading) return
        _uiState.update { it.copy(isLoading = true, errorMessage = null, message = null) }
        viewModelScope.launch {
            when (val result = authRepository.sendPhoneOtp(phone)) {
                is ApiResult.Success -> _uiState.update {
                    it.copy(
                        isLoading = false,
                        message = result.data.message ?: "Đã gửi lại mã OTP qua Zalo."
                    )
                }
                is ApiResult.Error -> _uiState.update {
                    it.copy(isLoading = false, errorMessage = result.message)
                }
                else -> _uiState.update { it.copy(isLoading = false, errorMessage = "Không gửi được OTP.") }
            }
        }
    }

    fun verify() {
        val state = _uiState.value
        val phone = state.phone.trim()
        val code = state.otp.trim()
        if (phone.isBlank()) {
            _uiState.update { it.copy(errorMessage = "Vui lòng nhập số điện thoại.") }
            return
        }
        if (!Regex("^\\d{6}$").matches(code)) {
            _uiState.update { it.copy(errorMessage = "Mã OTP gồm 6 chữ số.") }
            return
        }
        if (state.isLoading) return
        _uiState.update { it.copy(isLoading = true, errorMessage = null) }
        viewModelScope.launch {
            when (val result = authRepository.verifyPhoneOtp(phone, code)) {
                is ApiResult.Success -> _uiState.update {
                    it.copy(
                        isLoading = false,
                        verified = true,
                        verifiedPhone = it.phone,
                        errorMessage = null,
                        message = "Xác thực số điện thoại thành công."
                    )
                }
                is ApiResult.Error -> _uiState.update {
                    it.copy(isLoading = false, errorMessage = result.message)
                }
                else -> _uiState.update { it.copy(isLoading = false, errorMessage = "Xác thực thất bại.") }
            }
        }
    }
}
