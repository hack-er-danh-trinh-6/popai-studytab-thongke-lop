package com.health.pop.ui.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.health.pop.ui.common.PopButton
import com.health.pop.ui.common.PopErrorBanner
import com.health.pop.ui.common.PopField
import com.health.pop.ui.common.PopMint
import com.health.pop.ui.common.PopMood
import com.health.pop.ui.common.PopPage
import com.health.pop.ui.common.PopPillButton
import com.health.pop.ui.common.PopSun
import com.health.pop.ui.common.PopText
import com.health.pop.ui.common.StickerCard
import com.health.pop.ui.common.rememberPopPalette

@Composable
fun PhoneOtpScreen(
    viewModel: PhoneOtpViewModel,
    onClose: () -> Unit,
    allowClose: Boolean = true
) {
    val c = rememberPopPalette()
    val state by viewModel.uiState.collectAsState()
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }

    PopPage(
        c = c,
        label = "POP AI  ·  TÀI KHOẢN",
        title = "Xác thực số điện thoại",
        bubble = when {
            state.verified -> "Số điện thoại của bạn đã được xác thực!"
            state.linkCode != null -> "Gửi lệnh trong Zalo cho bot, rồi nhập mã OTP nhé."
            else -> "Nhập số điện thoại để nhận mã OTP qua Zalo."
        },
        mood = if (state.verified) PopMood.Happy else PopMood.Happy,
        heroActions = if (allowClose) {
            {
                PopPillButton(text = "Đóng", c = c, onClick = onClose)
            }
        } else null
    ) {
        state.errorMessage?.let { PopErrorBanner(it, c) }
        state.message?.let { PopText(it, c.accent, 14, weight = FontWeight.Bold) }

        if (state.verified) {
            StickerCard(c, fill = PopMint) {
                PopText("✅ Đã xác thực", c.text, 18, weight = FontWeight.Black)
                Spacer(Modifier.height(4.dp))
                PopText(
                    state.verifiedPhone?.let { "Số điện thoại $it đã được xác thực." }
                        ?: "Tài khoản của bạn đã xác thực số điện thoại.",
                    c.textSoft, 14
                )
            }
            return@PopPage
        }

        PopField(
            value = state.phone,
            onValueChange = viewModel::onPhoneChange,
            hint = "0912345678",
            c = c,
            label = "Số điện thoại",
            badge = "📱",
            keyboardType = KeyboardType.Phone,
            imeAction = ImeAction.Done,
            enabled = !state.isLoading
        )
        PopButton(
            text = if (state.linkCode == null) "Tạo mã liên kết" else "Tạo mã liên kết mới",
            c = c,
            onClick = viewModel::createLinkCode,
            loading = state.isLoading
        )

        state.linkCode?.let { code ->
            StickerCard(c, fill = PopSun) {
                PopText("1. Gửi lệnh này cho bot Zalo POP AI", c.text, 14, weight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                PopText("/lienket $code", c.text, 24, weight = FontWeight.Black)
                Spacer(Modifier.height(8.dp))
                PopText(
                    state.instruction ?: "Mở Zalo, tìm bot và nhắn tin vừa tạo. Bot sẽ gửi mã OTP 6 số về Zalo của bạn.",
                    c.textSoft, 13
                )
                Spacer(Modifier.height(8.dp))
                PopPillButton(
                    text = if (copied) "Đã sao chép ✓" else "Sao chép lệnh",
                    c = c,
                    onClick = {
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("lenh lien ket", "/lienket $code"))
                        copied = true
                    },
                    fill = PopMint
                )
            }

            PopField(
                value = state.otp,
                onValueChange = viewModel::onOtpChange,
                hint = "123456",
                c = c,
                label = "2. Nhập mã OTP nhận được trong Zalo",
                badge = "🔑",
                keyboardType = KeyboardType.NumberPassword,
                imeAction = ImeAction.Done,
                onImeAction = viewModel::verify,
                enabled = !state.isLoading
            )
            PopButton(
                text = "Xác nhận OTP",
                c = c,
                onClick = viewModel::verify,
                loading = state.isLoading
            )
            PopPillButton(
                text = "Gửi lại OTP",
                c = c,
                onClick = viewModel::resendOtp,
                enabled = !state.isLoading,
                modifier = Modifier.fillMaxWidth()
            )
        }

        PopText(
            "Bot Zalo sẽ không hỏi mật khẩu hay mã OTP của bạn. Không chia sẻ mã OTP cho người khác.",
            c.textSoft, 12
        )
    }
}
