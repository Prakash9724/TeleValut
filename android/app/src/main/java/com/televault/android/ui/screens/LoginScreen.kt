package com.televault.android.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.televault.android.ui.theme.*
import com.televault.android.ui.viewmodel.AuthStep
import com.televault.android.ui.viewmodel.MainViewModel

@Composable
fun LoginScreen(viewModel: MainViewModel) {
    val state by viewModel.loginState.collectAsState()

    // Step backward through login steps without ever losing entered phone number or base URL
    BackHandler(enabled = state.step != AuthStep.PHONE) {
        viewModel.stepBackLogin()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(TvFog)
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = Icons.Default.CloudDone,
            contentDescription = "TeleVault Logo",
            tint = TvInk,
            modifier = Modifier.size(48.dp)
        )
        Spacer(Modifier.height(12.dp))
        Text(
            "TeleVault",
            fontSize = 24.sp,
            fontWeight = FontWeight.Bold,
            color = TvInk,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            "Personal Cloud Storage & Camera Roll Sync",
            fontSize = 13.sp,
            color = TvSlate
        )
        Spacer(Modifier.height(24.dp))

        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            colors = CardDefaults.cardColors(containerColor = TvSheet),
            border = CardDefaults.outlinedCardBorder()
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {

                if (state.step != AuthStep.PHONE) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        IconButton(
                            onClick = viewModel::stepBackLogin,
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back to previous login step",
                                tint = TvInk
                            )
                        }
                        Text(
                            text = "Phone: ${state.phone}",
                            fontSize = 12.sp,
                            color = TvSlate
                        )
                    }
                }

                OutlinedTextField(
                    value = state.baseUrl,
                    onValueChange = viewModel::updateBaseUrl,
                    label = { Text("Backend Server URL") },
                    placeholder = { Text("http://127.0.0.1:8000") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !state.isLoading && state.step == AuthStep.PHONE
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    FilterChip(
                        selected = state.baseUrl.contains("127.0.0.1"),
                        onClick = { viewModel.updateBaseUrl("http://127.0.0.1:8000") },
                        enabled = !state.isLoading && state.step == AuthStep.PHONE,
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                        label = { Text("USB Phone", fontSize = 11.sp) }
                    )
                    FilterChip(
                        selected = state.baseUrl.contains("10.0.2.2"),
                        onClick = { viewModel.updateBaseUrl("http://10.0.2.2:8000") },
                        enabled = !state.isLoading && state.step == AuthStep.PHONE,
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                        label = { Text("Emulator", fontSize = 11.sp) }
                    )
                }
                Text(
                    "USB Phone (with adb reverse): http://127.0.0.1:8000 • Wi-Fi LAN: http://<PC-IP>:8000",
                    fontSize = 11.sp,
                    color = TvSlate
                )

                val primaryColors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary
                )

                when (state.step) {
                    AuthStep.PHONE -> {
                        OutlinedTextField(
                            value = state.phone,
                            onValueChange = viewModel::updatePhone,
                            label = { Text("Phone Number (with country code)") },
                            placeholder = { Text("+919876543210") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = viewModel::sendOtp,
                            enabled = state.phone.isNotBlank() && !state.isLoading,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            colors = primaryColors
                        ) {
                            if (state.isLoading) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(18.dp),
                                    color = MaterialTheme.colorScheme.onPrimary,
                                    strokeWidth = 2.dp
                                )
                            } else {
                                Text("Send Telegram OTP")
                            }
                        }
                    }

                    AuthStep.OTP -> {
                        OutlinedTextField(
                            value = state.code,
                            onValueChange = viewModel::updateOtpCode,
                            label = { Text("Telegram Login Code") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = viewModel::verifyOtp,
                            enabled = state.code.isNotBlank() && !state.isLoading,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            colors = primaryColors
                        ) {
                            Text(if (state.isLoading) "Verifying..." else "Verify & Sign In")
                        }
                        TextButton(
                            onClick = viewModel::stepBackLogin,
                            modifier = Modifier.align(Alignment.End).defaultMinSize(minHeight = 48.dp)
                        ) {
                            Text("Change phone number", color = TvSlate, fontSize = 12.sp)
                        }
                    }

                    AuthStep.TELEGRAM_2FA -> {
                        OutlinedTextField(
                            value = state.password2fa,
                            onValueChange = viewModel::update2faPassword,
                            label = { Text("Telegram 2FA Password") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = viewModel::verifyTelegram2fa,
                            enabled = state.password2fa.isNotBlank() && !state.isLoading,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            colors = primaryColors
                        ) {
                            Text(if (state.isLoading) "Unlocking..." else "Verify 2FA Password")
                        }
                    }

                    AuthStep.TOTP -> {
                        OutlinedTextField(
                            value = state.totpCode,
                            onValueChange = viewModel::updateTotpCode,
                            label = { Text("Authenticator Code (or Recovery Code)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = viewModel::verifyTotp,
                            enabled = state.totpCode.isNotBlank() && !state.isLoading,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            colors = primaryColors
                        ) {
                            Text(if (state.isLoading) "Verifying..." else "Complete Sign In")
                        }
                    }
                }

                state.infoMessage?.let {
                    Text(it, color = TvEmerald, fontSize = 12.sp)
                }
                state.error?.let {
                    Text(it, color = TvFault, fontSize = 12.sp)
                }
            }
        }
    }
}
